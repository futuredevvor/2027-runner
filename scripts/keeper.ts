import { setTimeout as sleep } from "node:timers/promises";
import { NATIVE_MINT,TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { context,wallet,fetchConfig,assertRouting,clusterTime,START_TS,requireKey,budget,envInt,envNumber,executeFlag,submit,fail,sendIndividually } from "./common.js";
import { buildTrade } from "./trade.js";

async function main(){
  const c=context(),payer=wallet(),execute=executeFlag(),once=process.argv.includes("--once");
  const cap=envInt("TRADE_CAP_LAMPORTS","100000000"),minimum=envInt("MIN_TRADE_LAMPORTS","1000000"),slippage=envNumber("SLIPPAGE_BPS","100",1,500),poll=envNumber("POLL_SECONDS","60",10,3600);
  requireKey((await fetchConfig(c)).keeper,payer.publicKey,"Wrong keeper signer");
  console.log("Keeper",execute?"LIVE":"DRY RUN",c.vault.toBase58(),"start",new Date(Number(START_TS)*1000).toISOString());
  async function tick(){
    const now=await clusterTime(c);if(now<START_TS){console.log("Waiting until activation");return;}
    const cfg=await fetchConfig(c);await assertRouting(c);
    // Official SDK builds current curve/pool sweeps, consolidation and distribution.
    // Send separately to avoid oversized transactions. Re-check routing each tick.
    const fees=await c.online.buildDistributeCreatorFeesInstructions(c.mint,{quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,payer:payer.publicKey});
    if(execute){
      // A sub-threshold/no-fee distribution must not block spending SOL already in the vault.
      try {
      // Try all instructions atomically first; sequential fallback only for size.
      try{await submit(c,payer,fees.instructions,"collect creator fees",true);}
      catch(e){if(!/packet size|encoding overruns|too large/i.test(String(e)))throw e;await sendIndividually(c,payer,fees.instructions,"collect");}
      } catch(e) { console.error("Fee collection deferred:",String(e)); }
    }else console.log("Would collect",fees.instructions.length,"fee instructions");
    if(cfg.lastBuy!==0n&&now<cfg.lastBuy+BigInt(cfg.cooldown)){console.log("Cooldown");return;}
    const balance=BigInt(await c.connection.getBalance(c.vault,"confirmed")),maxCost=budget(balance,cfg.maxBatch,cap);
    if(maxCost<minimum){console.log("Treasury below minimum spendable amount:",balance.toString());return;}
    const trade=await buildTrade(c,payer.publicKey,maxCost,slippage);
    console.log("Buy",trade.venue===0?"Pump":"PumpSwap","base units",trade.amount.toString(),"max lamports",trade.cost.toString());
    await submit(c,payer,trade.instructions,"buyback",execute);
  }
  do {
    try{await tick();}
    catch(e){if(once)throw e;console.error(new Date().toISOString(),String(e));}
    if(!once)await sleep(poll*1000);
  }while(!once);
}
main().catch(fail);
