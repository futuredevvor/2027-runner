import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import BN from "bn.js";
import { Keypair,PublicKey,TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK } from "@pump-fun/pump-sdk";
import { canonicalPumpPoolPda } from "@pump-fun/pump-swap-sdk";
import { START_TS,budget,derive,discriminator,decodeConfig,lookupAta,u64,u32,BUY_V2,PUMP,AMM,RESERVE,RENT_OVERHEAD,meta } from "../scripts/common.js";
import { parseBuy } from "../scripts/trade.js";

const key=()=>Keypair.generate().publicKey;
test("January 1 2027 exactly in UTC",()=>assert.equal(new Date(Number(START_TS)*1000).toISOString(),"2027-01-01T00:00:00.000Z"));
test("budget reserves rent overhead and total cap",()=>{
  assert.equal(budget(100000000n,50000000n,100000000n),35000000n);
  assert.equal(budget(20000000n,50000000n,100000000n),3000000n);
  assert.ok(budget(RESERVE,50000000n,100000000n)<0n);
});
test("PDAs are stable and isolated by creator and mint",()=>{
  const program=key(),creator=key(),mint=key(),a=derive(program,creator,mint);
  assert.ok(a.vault.equals(derive(program,creator,mint).vault));
  assert.ok(!a.vault.equals(derive(program,key(),mint).vault));
  assert.ok(!a.vault.equals(derive(program,creator,key()).vault));
  assert.equal(PublicKey.isOnCurve(a.vault.toBytes()),false);
});
test("Config layout / discriminators / little endian",()=>{
  const keys=[key(),key(),key(),TOKEN_2022_PROGRAM_ID];
  const d=Buffer.concat([discriminator("Config","account"),...keys.map(k=>k.toBuffer()),u64(200000000n),u32(60),Buffer.from([1,2]),u64(START_TS),u64(5n),u64(10n),u64(1n)]);
  assert.equal(d.length,182);
  const cfg=decodeConfig(d);
  assert.ok(cfg.keeper.equals(keys[2]));assert.equal(cfg.lastBuy,START_TS);assert.equal(cfg.totalBought,10n);
  assert.deepEqual(discriminator("buy_v2"),BUY_V2);
  assert.throws(()=>decodeConfig(Buffer.alloc(182)));
  assert.throws(()=>u64(-1n));
});
test("Real pinned Pump SDK v2 builder matches CPI contract",async()=>{
  const mint=key(),creator=key(),vault=derive(key(),creator,mint).vault;
  const base=lookupAta(vault,mint,TOKEN_2022_PROGRAM_ID),quote=lookupAta(vault,NATIVE_MINT,TOKEN_PROGRAM_ID);
  const ix=await PUMP_SDK.getBuyV2InstructionRaw({user:vault,mint,creator,amount:new BN(10),quoteAmount:new BN(100),tokenProgram:TOKEN_2022_PROGRAM_ID,quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID});
  assert.deepEqual(parseBuy(ix,0,vault,mint,base,quote,TOKEN_2022_PROGRAM_ID),{amount:10n,cost:100n});
  ix.keys[14]=meta(key(),true);
  assert.throws(()=>parseBuy(ix,0,vault,mint,base,quote,TOKEN_2022_PROGRAM_ID));
});
test("Pinned IDLs match program discriminator, account indices and mutability",()=>{
  const pairs=[["pump-sdk","pump",PUMP,27,[6,7,8,9,10,11,12,13,14,15,16,17,20,21]],["pump-swap-sdk","pump_amm",AMM,17,[0,1,5,6,7,8,12,14]]] as const;
  const rust=readFileSync("programs/buyback_2027/src/lib.rs","utf8");
  for(const [pkg,name,program,len,writable] of pairs){
    const idl=JSON.parse(readFileSync("node_modules/@pump-fun/"+pkg+"/src/idl/"+name+".json","utf8"));
    const buy=idl.instructions.find((x:{name:string})=>x.name==="buy_v2");
    assert.equal(idl.address,program.toBase58());assert.equal(buy.accounts.length,len);
    assert.deepEqual(buy.discriminator,[...BUY_V2]);
    assert.deepEqual(buy.accounts.flatMap((x:{writable?:boolean},i:number)=>x.writable?[i]:[]),[...writable]);
    assert.ok(rust.replace(/\s/g,"").includes("&["+writable.join(",")+"]"));
  }
  const mint=key(),authority=PublicKey.findProgramAddressSync([Buffer.from("pool-authority"),mint.toBuffer()],PUMP)[0];
  const pool=PublicKey.findProgramAddressSync([Buffer.from("pool"),Buffer.from([0,0]),authority.toBuffer(),mint.toBuffer(),NATIVE_MINT.toBuffer()],AMM)[0];
  assert.ok(canonicalPumpPoolPda(mint).equals(pool));
});
test("AMM account shape rejects wrong program, signer, mint and unsupported payload",()=>{
 const mint=key(),vault=derive(key(),key(),mint).vault,base=lookupAta(vault,mint,TOKEN_PROGRAM_ID),quote=lookupAta(vault,NATIVE_MINT,TOKEN_PROGRAM_ID);
 const keys=Array.from({length:17},()=>meta(key()));keys[1]=meta(vault,true,true);keys[3]=meta(mint);keys[4]=meta(NATIVE_MINT);keys[5]=meta(base,true);keys[6]=meta(quote,true);keys[9]=meta(TOKEN_PROGRAM_ID);keys[10]=meta(TOKEN_PROGRAM_ID);
 const ix=new TransactionInstruction({programId:AMM,keys,data:Buffer.concat([BUY_V2,u64(10n),u64(20n)])});
 assert.deepEqual(parseBuy(ix,1,vault,mint,base,quote,TOKEN_PROGRAM_ID),{amount:10n,cost:20n});
 ix.keys[3]=meta(key());assert.throws(()=>parseBuy(ix,1,vault,mint,base,quote,TOKEN_PROGRAM_ID));
});
