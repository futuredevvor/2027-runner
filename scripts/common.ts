import "dotenv/config";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Connection, PublicKey, Keypair, TransactionInstruction, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type AccountMeta } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, feeSharingConfigPda, PUMP_FEE_PROGRAM_ID } from "@pump-fun/pump-sdk";

export const START_TS = 1798761600n;
export const RESERVE = 2000000n;
export const RENT_OVERHEAD = 15000000n;
export const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const BUY_V2 = Buffer.from([184,23,238,97,103,197,211,61]);
export const discriminator = (name: string, namespace = "global") => createHash("sha256").update(namespace+":"+name).digest().subarray(0,8);
export function u64(value: bigint) { if (value < 0n || value > 0xffffffffffffffffn) throw Error("u64 range"); const b=Buffer.alloc(8); b.writeBigUInt64LE(value); return b; }
export function u32(value: number) { if(!Number.isInteger(value)||value<0||value>0xffffffff) throw Error("u32 range"); const b=Buffer.alloc(4); b.writeUInt32LE(value); return b; }
export function derive(program: PublicKey, creator: PublicKey, mint: PublicKey) {
  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config"),creator.toBuffer(),mint.toBuffer()],program);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"),config.toBuffer()],program);
  return {config,vault};
}
export function lookupAta(owner: PublicKey,mint: PublicKey,tokenProgram: PublicKey) {
  return getAssociatedTokenAddressSync(mint,owner,true,tokenProgram);
}
export function env(name: string) { const v=process.env[name]; if(!v) throw Error("Set "+name+" in .env"); return v; }
export function envInt(name:string, fallback:string) { const raw=process.env[name]??fallback; if(!/^\d+$/.test(raw))throw Error("Invalid integer "+name); return BigInt(raw); }
export function envNumber(name:string,fallback:string,min:number,max:number) {const n=Number(envInt(name,fallback)); if(!Number.isSafeInteger(n)||n<min||n>max)throw Error("Invalid "+name);return n;}
export function publicEnv(name:string) {return new PublicKey(env(name));}
export const meta=(pubkey:PublicKey,isWritable=false,isSigner=false):AccountMeta=>({pubkey,isWritable,isSigner});
export function wallet() {
  const p=env("KEYPAIR").replace(/^~(?=\/)/,homedir());
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p,"utf8"))));
}
export function context() {
  const connection=new Connection(env("RPC_URL"),"confirmed");
  const program=publicEnv("PROGRAM_ID"), mint=publicEnv("MINT"), creator=publicEnv("CREATOR");
  return {connection,program,mint,creator,...derive(program,creator,mint),online:new OnlinePumpSdk(connection)};
}
export type Context=ReturnType<typeof context>;
export function isSolQuote(quote:PublicKey) { return quote.equals(PublicKey.default)||quote.equals(NATIVE_MINT); }
export function requireKey(a:PublicKey,b:PublicKey,message:string) {if(!a.equals(b)) throw Error(message);}
export async function assertMint(c:Context) {
  const mint=await c.connection.getAccountInfo(c.mint);
  if(!mint||(!mint.owner.equals(TOKEN_PROGRAM_ID)&&!mint.owner.equals(TOKEN_2022_PROGRAM_ID))) throw Error("Unsupported mint account");
  return mint.owner;
}
export function decodeConfig(data:Buffer) {
  if(data.length!==182||!data.subarray(0,8).equals(discriminator("Config","account"))) throw Error("Unrecognized Config layout");
  return {creator:new PublicKey(data.subarray(8,40)),mint:new PublicKey(data.subarray(40,72)),keeper:new PublicKey(data.subarray(72,104)),tokenProgram:new PublicKey(data.subarray(104,136)),maxBatch:data.readBigUInt64LE(136),cooldown:data.readUInt32LE(144),lastBuy:data.readBigInt64LE(150),totalSpent:data.readBigUInt64LE(158),totalBought:data.readBigUInt64LE(166),buyCount:data.readBigUInt64LE(174)};
}
export async function fetchConfig(c:Context) {
  const info=await c.connection.getAccountInfo(c.config);
  if(!info||!info.owner.equals(c.program))throw Error("Config missing or owned by wrong program; initialize first");
  const cfg=decodeConfig(info.data);requireKey(cfg.creator,c.creator,"Wrong creator");requireKey(cfg.mint,c.mint,"Wrong mint");requireKey(cfg.tokenProgram,await assertMint(c),"Wrong token program");return cfg;
}
export async function sharing(c:Context) {
  const address=feeSharingConfigPda(c.mint);
  const account=await c.connection.getAccountInfo(address);
  if(account&&!account.owner.equals(PUMP_FEE_PROGRAM_ID))throw Error("Sharing config has unexpected owner");
  return {address,state:account?PUMP_SDK.decodeSharingConfig(account):null};
}
export async function assertRouting(c:Context) {
  const {state,address}=await sharing(c);
  if(!state||!state.adminRevoked||state.shareholders.length!==1||!state.shareholders[0].address.equals(c.vault)||state.shareholders[0].shareBps!==10000)
    throw Error("Fee sharing is not irreversibly routed 100% to this vault");
  requireKey(state.mint,c.mint,"Sharing mint mismatch");
  const curve=await c.online.fetchBondingCurve(c.mint);
  if(!isSolQuote(curve.quoteMint))throw Error("Only SOL-paired coins supported");
  requireKey(curve.creator,address,"Curve creator is not the sharing config");
  return curve;
}
export async function clusterTime(c:Context) {
  const slot=await c.connection.getSlot("confirmed");
  const t=await c.connection.getBlockTime(slot);
  if(t===null)throw Error("Cluster time unavailable");
  return BigInt(t);
}
export function budget(balance:bigint,maxBatch:bigint,cap:bigint) {
  const free=balance-RESERVE-RENT_OVERHEAD;
  const allowed=maxBatch-RENT_OVERHEAD;
  return [free,allowed,cap].reduce((a,b)=>a<b?a:b);
}
export async function submit(c:Context,payer:Keypair,ixs:TransactionInstruction[],label:string,execute:boolean) {
  const {blockhash,lastValidBlockHeight}=await c.connection.getLatestBlockhash("confirmed");
  const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:1000000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:envInt("PRIORITY_MICROLAMPORTS","1000")}),...ixs];
  const message=new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:blockhash,instructions}).compileToV0Message();
  const tx=new VersionedTransaction(message);tx.sign([payer]);
  const bytes=tx.serialize();
  if(bytes.length>1232)throw Error(label+" exceeds packet size; use separate sweep transactions");
  const sim=await c.connection.simulateTransaction(tx,{sigVerify:true,commitment:"confirmed"});
  if(sim.value.err)throw Error(label+" simulation failed: "+JSON.stringify(sim.value.err)+"\n"+(sim.value.logs??[]).join("\n"));
  if(!execute) { console.log(label+" simulation succeeded (not broadcast)");return; }
  const sig=await c.connection.sendRawTransaction(bytes,{skipPreflight:false,maxRetries:3,preflightCommitment:"confirmed"});
  const result=await c.connection.confirmTransaction({signature:sig,blockhash,lastValidBlockHeight},"confirmed");
  if(result.value.err)throw Error(label+" failed: "+sig+" "+JSON.stringify(result.value.err));
  console.log(label+": "+sig);
}
export async function sendIndividually(c:Context,payer:Keypair,ixs:TransactionInstruction[],label:string) {
  for(const [index,ix] of ixs.entries())await submit(c,payer,[ix],label+" "+(index+1)+"/"+ixs.length,true);
}
export const executeFlag=()=>process.argv.includes("--execute");
export function fail(error:unknown) { console.error(error instanceof Error?error.message:error);process.exitCode=1; }
