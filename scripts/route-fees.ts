import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { canonicalPumpPoolPda, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import { NATIVE_MINT,TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { context,wallet,requireKey,fetchConfig,sharing,isSolQuote,submit,executeFlag,fail,assertRouting } from "./common.js";

async function main(){
  const c=context(),payer=wallet(); requireKey(payer.publicKey,c.creator,"Creator keypair required");await fetchConfig(c);
  const program=await c.connection.getAccountInfo(c.program);if(!program?.executable)throw Error("Program is not deployed");
  const pool=canonicalPumpPoolPda(c.mint),quoteMint=NATIVE_MINT,quoteTokenProgram=TOKEN_PROGRAM_ID;
  const prepare=async()=>{
    const curve=await c.online.fetchBondingCurve(c.mint);
    if(!isSolQuote(curve.quoteMint)||curve.isCashbackCoin||curve.isHolderReward)throw Error("Unsupported coin");
    const poolInfo=await c.connection.getAccountInfo(pool);
    if(curve.complete&&!poolInfo)throw Error("Migration pending; retry after canonical pool exists");
    const state=poolInfo?PUMP_AMM_SDK.decodePool(poolInfo):null;
    const sweeps=[];
    if(curve.creatorFee.gtn(0))sweeps.push(await PUMP_SDK.sweepCreatorFeeInstruction({payer:payer.publicKey,mint:c.mint,creator:curve.creator,quoteMint,quoteTokenProgram}));
    if(state?.creatorFees.gtn(0))sweeps.push(await PUMP_SDK.sweepPoolCreatorFeeInstruction({payer:payer.publicKey,mint:c.mint,coinCreator:state.coinCreator,quoteMint,quoteTokenProgram}));
    return {curve,poolInfo,sweeps};
  };
  console.log("IRREVERSIBLE: 100% of future creator fees ->",c.vault.toBase58());
  console.log("Pending fees swept during share update go to prior shareholders. Deposit historical fee proceeds manually if desired.");
  if(!executeFlag()||!process.argv.includes("--confirm-irreversible")) {console.log("Preview only. To proceed after audit: --execute --confirm-irreversible");return;}
  let s=await sharing(c);
  if(s.state?.adminRevoked){await assertRouting(c);console.log("Already routed");return;}
  if(!s.state){
    const p=await prepare();requireKey(p.curve.creator,c.creator,"Not current creator");
    await submit(c,payer,[...p.sweeps,await PUMP_SDK.createFeeSharingConfig({creator:c.creator,mint:c.mint,pool:p.poolInfo?pool:null})],"create sharing config",true);
    s=await sharing(c);
  }
  if(!s.state)throw Error("Sharing config not found after create");
  requireKey(s.state.admin,c.creator,"Sharing admin mismatch");
  const p=await prepare();requireKey(p.curve.creator,s.address,"Creator not sharing PDA");
  const update=await PUMP_SDK.updateFeeSharesV2({authority:c.creator,mint:c.mint,currentShareholders:s.state.shareholders.map(x=>x.address),newShareholders:[{address:c.vault,shareBps:10000}],quoteMint,quoteTokenProgram,bondingCurveComplete:p.curve.complete});
  await submit(c,payer,[...p.sweeps,update],"revoke sharing admin and route fees",true);
  await assertRouting(c);console.log("Verified: one shareholder, 100%, admin revoked.");
}
main().catch(fail);
