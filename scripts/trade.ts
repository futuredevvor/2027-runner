import BN from "bn.js";
import { TransactionInstruction,SystemProgram,PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID,NATIVE_MINT,createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { PUMP_SDK,getBuyTokenAmountFromSolAmount } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk,PUMP_AMM_SDK,canonicalPumpPoolPda,supportsTradeV2 } from "@pump-fun/pump-swap-sdk";
import { type Context,meta,discriminator,u64,BUY_V2,PUMP,AMM,lookupAta,requireKey,fetchConfig,isSolQuote } from "./common.js";

export function parseBuy(ix:TransactionInstruction,venue:0|1,vault:PublicKey,mint:PublicKey,base:PublicKey,quote:PublicKey,token:PublicKey) {
  const expected=venue===0?PUMP:AMM;
  requireKey(ix.programId,expected,"Wrong buy program");
  if(ix.data.length!==(venue===0?25:24)||!ix.data.subarray(0,8).equals(BUY_V2)||(venue===0&&ix.data[24]!==0))throw Error("Unknown buy instruction layout");
  if(ix.keys.length!==(venue===0?27:17))throw Error("Unknown buy account layout");
  const indices=venue===0?[13,1,14,15,3,4,2]:[1,3,5,6,9,10,4];
  for(const [i,key] of [vault,mint,base,quote,token,TOKEN_PROGRAM_ID,NATIVE_MINT].entries())requireKey(ix.keys[indices[i]].pubkey,key,"SDK account layout mismatch");
  for(const [i,k] of ix.keys.entries())if(k.isSigner!==(i===indices[0]))throw Error("Unexpected SDK signer");
  const amount=ix.data.readBigUInt64LE(8),cost=ix.data.readBigUInt64LE(16);
  if(amount===0n||cost===0n)throw Error("Empty quote");
  return {amount,cost};
}
export async function buildTrade(c:Context,payer:PublicKey,cap:bigint,slippageBps:number){
  const cfg=await fetchConfig(c), token=cfg.tokenProgram;
  const base=lookupAta(c.vault,c.mint,token),quote=lookupAta(c.vault,NATIVE_MINT,TOKEN_PROGRAM_ID);
  const curve=await c.online.fetchBuyState(c.mint,c.vault,token,NATIVE_MINT);
  if(!isSolQuote(curve.bondingCurve.quoteMint)||curve.bondingCurve.isCashbackCoin||curve.bondingCurve.isHolderReward)throw Error("Unsupported coin type");
  const pool=canonicalPumpPoolPda(c.mint);const poolInfo=await c.connection.getAccountInfo(pool);
  const venue:0|1=poolInfo?1:0;
  if(!poolInfo&&curve.bondingCurve.complete)throw Error("Migration pending");
  // Fixed output quote at a discounted budget, then a hard maximum input.
  const quotedBudget=cap*10000n/BigInt(10000+slippageBps);
  let ixs:TransactionInstruction[];
  if(venue===0){
    const [global,feeConfig,supply]=await Promise.all([c.online.fetchGlobal(),c.online.fetchFeeConfig(),c.connection.getTokenSupply(c.mint)]);
    const amount=getBuyTokenAmountFromSolAmount({global,feeConfig,mintSupply:new BN(supply.value.amount),bondingCurve:curve.bondingCurve,amount:new BN(quotedBudget.toString()),quoteMint:NATIVE_MINT});
    ixs=await PUMP_SDK.buyV2Instructions({global,bondingCurveAccountInfo:curve.bondingCurveAccountInfo,bondingCurve:curve.bondingCurve,associatedUserAccountInfo:curve.associatedUserAccountInfo,mint:c.mint,user:c.vault,amount,quoteAmount:new BN(cap.toString()),slippage:0,tokenProgram:token,quoteTokenProgram:TOKEN_PROGRAM_ID});
  }else{
    const online=new OnlinePumpAmmSdk(c.connection),state=await online.swapSolanaState(pool,c.vault);
    requireKey(state.pool.baseMint,c.mint,"Pool base mismatch");requireKey(state.pool.quoteMint,NATIVE_MINT,"Pool quote mismatch");
    if(!supportsTradeV2(state.pool))throw Error("Cashback pool unsupported");
    ixs=await PUMP_AMM_SDK.buyQuoteInput(state,new BN(quotedBudget.toString()),slippageBps/100,{v2:true});
  }
  const buy=ixs.find(x=>x.programId.equals(venue===0?PUMP:AMM)&&x.data.subarray(0,8).equals(BUY_V2));
  if(!buy)throw Error("SDK did not produce expected buy_v2");
  const {amount,cost}=parseBuy(buy,venue,c.vault,c.mint,base,quote,token);
  if(cost>cap)throw Error("SDK maximum cost exceeds cap; retry at smaller budget");
  // Do not forward SDK setup/cleanup instructions signed by the PDA.
  // Keeper pays ATA rent; the contract wraps and unwraps WSOL itself.
  const setup=[createAssociatedTokenAccountIdempotentInstruction(payer,base,c.vault,c.mint,token)];
  if(venue===1)setup.push(createAssociatedTokenAccountIdempotentInstruction(payer,quote,c.vault,NATIVE_MINT,TOKEN_PROGRAM_ID));
  const keys=[meta(payer,false,true),meta(c.config,true),meta(c.vault,true),meta(base,true),meta(quote,true),meta(buy.programId),meta(TOKEN_PROGRAM_ID),meta(SystemProgram.programId),
    ...buy.keys.map(k=>meta(k.pubkey,k.isWritable,false))];
  const wrapper=new TransactionInstruction({programId:c.program,keys,data:Buffer.concat([discriminator("execute_buyback"),Buffer.from([venue]),u64(amount),u64(cost)])});
  return {instructions:[...setup,wrapper],venue,amount,cost};
}
