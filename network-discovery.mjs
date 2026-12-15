import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const discoveryPort=41778;
const prefix='agenda-alldev-discovery-v1';
const ipv4Number=value=>value.split('.').reduce((result,part)=>(result<<8)|Number(part),0);

export function createConnectionKey() {
  return generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'});
}

export function connectionIdentity(pem) {
  const privateKey=createPrivateKey(pem);
  const {x,y}=createPublicKey(privateKey).export({format:'jwk'});
  const key=Buffer.concat([Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]);
  const code=createHash('sha256').update(key).digest().readBigUInt64BE().toString().padStart(20,'0');
  return {privateKey,key:key.toString('base64'),code};
}

export function discoveryReply(identity,url,fingerprint,packet) {
  if (packet.length>256) return null;
  let query;
  try { query=JSON.parse(packet.toString('utf8')); }
  catch { return null; }
  if (query?.v!==1 || query.code!==identity.code || typeof query.nonce!=='string' ||
      !/^[A-Za-z0-9+/]{22}==$/.test(query.nonce)) return null;
  const {nonce}=query;
  const payload=[prefix,identity.code,nonce,url,fingerprint].join('\n');
  const signature=sign('sha256',Buffer.from(payload),{key:identity.privateKey,dsaEncoding:'ieee-p1363'});
  return Buffer.from(JSON.stringify({v:1,nonce,url,fingerprint,key:identity.key,signature:signature.toString('base64')}));
}

export function startNetworkDiscovery({identity,address,port,certificate,ready,failed}) {
  const adapter=Object.values(networkInterfaces()).flat().find(item=>item?.address===address);
  if (!adapter?.netmask) throw new Error('A Ethernet configurada não está disponível.');
  const mask=ipv4Number(adapter.netmask), network=ipv4Number(address)&mask;
  const url='https://'+address+':'+port;
  const fingerprint=createHash('sha256').update(certificate).digest('base64');
  const socket=createSocket('udp4');
  socket.on('error',error=>{failed(error);socket.close();});
  socket.on('message',(packet,remote)=>{
    if (!isIPv4(remote.address) || (ipv4Number(remote.address)&mask)!==network) return;
    const response=discoveryReply(identity,url,fingerprint,packet);
    if (response) socket.send(response,remote.port,remote.address,error=>{
      if (error) console.error('Resposta de descoberta:',error.message);
    });
  });
  socket.bind(discoveryPort,'0.0.0.0',ready);
  return socket;
}
