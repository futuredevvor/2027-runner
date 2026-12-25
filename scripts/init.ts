import { SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { context,wallet,assertMint,publicEnv,requireKey,envInt,envNumber,discriminator,u64,u32,meta,submit,executeFlag,fail,RESERVE,RENT_OVERHEAD,isSolQuote } from "./common.js";

async function main(){
  const c=context(),payer=wallet(),keeper=publicEnv("KEEPER");requireKey(payer.publicKey,c.creator,"Creator keypair required");
  await assertMint(c);
  const curve=await c.online.fetchBondingCurve(c.mint);
  if(!isSolQuote(curve.quoteMint)||curve.isCashbackCoin||curve.isHolderReward)throw Error("Only normal SOL creator-fee coins supported");
  requireKey(curve.creator,c.creator,"Creator is not the coin's current creator; initialize before routing");
  const maxBatch=envInt("MAX_BATCH_LAMPORTS","1000000000"),cooldown=envNumber("COOLDOWN_SECONDS","60",30,86400);
  if(maxBatch<=RENT_OVERHEAD)throw Error("Batch cap too low");
  if(await c.connection.getAccountInfo(c.config))throw Error("Config already exists");
  const ix=new TransactionInstruction({programId:c.program,keys:[meta(c.creator,true,true),meta(c.mint),meta(c.config,true),meta(c.vault),meta(SystemProgram.programId)],data:Buffer.concat([discriminator("initialize"),keeper.toBuffer(),u64(maxBatch),u32(cooldown)])});
  console.log({config:c.config.toBase58(),vault:c.vault.toBase58(),keeper:keeper.toBase58(),maxBatch:maxBatch.toString(),cooldown});
  await submit(c,payer,[ix,SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:c.vault,lamports:RESERVE})],"initialize + seed vault",executeFlag());
}
main().catch(fail);
