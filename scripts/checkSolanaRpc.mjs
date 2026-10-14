import 'dotenv/config';
export async function checkRpc(endpoint,transport=fetch){
  if(!endpoint)throw Error('NOVI_SOLANA_RPC_URL is not set in the server-only .env.');
  let url;try{url=new URL(endpoint);}catch{throw Error('RPC endpoint is not a valid URL.');}
  if(url.protocol!=='https:')throw Error('A mainnet RPC endpoint must use HTTPS.');
  const call=async(method,params=[])=>{
    try{const response=await transport(url.toString(),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw Error('RPC HTTP error');const body=await response.json();if(body.error||body.result===undefined)throw Error('RPC method failed');return body.result;
    }catch{throw Error(`RPC ${method} failed. Check provider credentials, quotas and connectivity; endpoint details are hidden.`);}
  };
  const genesis=await call('getGenesisHash');
  if(genesis!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('RPC is not Solana mainnet. Do not use devnet or testnet for real subscription verification.');
  const slot=await call('getSlot',[{commitment:'finalized'}]);
  if(!Number.isSafeInteger(slot)||slot<=0)throw Error('RPC returned an invalid finalized slot.');
  const address='BjE9givgn76we7v5tFAWe8km5wyP7cnaWDZqGm3ZGz5N';
  const history=await call('getSignaturesForAddress',[address,{limit:1,commitment:'finalized'}]);
  if(!Array.isArray(history))throw Error('RPC returned invalid transaction history.');
  let transactionLookup='No recipient history available; transaction lookup remains unverified.';
  if(history.length){const tx=await call('getTransaction',[history[0].signature,{commitment:'finalized',encoding:'jsonParsed',maxSupportedTransactionVersion:0}]);transactionLookup=tx?'Latest recipient transaction lookup succeeded.':'Provider returned no transaction; historical retention remains unverified.';}
  return {network:'Solana mainnet',finalizedSlot:slot,historyQuery:'available',transactionLookup,checkoutEnabled:false,tradingEnabled:false};
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/checkSolanaRpc.mjs')){
  try{console.log(JSON.stringify(await checkRpc(process.env.NOVI_SOLANA_RPC_URL),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
