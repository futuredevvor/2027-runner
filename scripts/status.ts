import { context,fetchConfig,sharing,clusterTime,START_TS,fail,lookupAta } from "./common.js";
import { getAccount } from "@solana/spl-token";
async function main(){
  const c=context(),cfg=await fetchConfig(c),s=await sharing(c);
  const base=lookupAta(c.vault,c.mint,cfg.tokenProgram);
  const balance=await c.connection.getBalance(c.vault);
  const ataInfo=await c.connection.getAccountInfo(base);
  const tokens=ataInfo?(await getAccount(c.connection,base,"confirmed",cfg.tokenProgram)).amount:0n;
  console.log(JSON.stringify({program:c.program,config:c.config,vault:c.vault,baseAta:base,active:(await clusterTime(c))>=START_TS,activation:new Date(Number(START_TS)*1000).toISOString(),vaultLamports:balance,lockedBaseUnits:tokens,sharing:s.state?{adminRevoked:s.state.adminRevoked,shareholders:s.state.shareholders}:null,...cfg},(_,v)=>typeof v==="bigint"?v.toString():v,2));
}
main().catch(fail);
