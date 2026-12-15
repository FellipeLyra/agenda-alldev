import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey,verify } from 'node:crypto';
import { connectionIdentity,createConnectionKey,discoveryReply } from '../network-discovery.mjs';

test('o mesmo banco mantém o código do servidor e instalações novas recebem códigos próprios',()=>{
  const pem=createConnectionKey();
  const first=connectionIdentity(pem);
  assert.match(first.code,/^\d{20}$/);
  assert.equal(connectionIdentity(pem).code,first.code);
  assert.notEqual(connectionIdentity(createConnectionKey()).code,first.code);
});

test('a busca só responde ao código correto e assina endereço, certificado e desafio',()=>{
  const identity=connectionIdentity(createConnectionKey());
  const nonce=Buffer.alloc(16,25).toString('base64');
  const url='https://192.168.1.8:41777';
  const fingerprint=Buffer.alloc(32,42).toString('base64');
  const query=code=>Buffer.from(JSON.stringify({v:1,code,nonce}));
  assert.equal(discoveryReply(identity,url,fingerprint,query('12345678901234567890')),null);
  assert.equal(discoveryReply(identity,url,fingerprint,Buffer.from('null')),null);
  assert.equal(discoveryReply(identity,url,fingerprint,Buffer.alloc(257)),null);
  const response=JSON.parse(discoveryReply(identity,url,fingerprint,query(identity.code)));
  const point=Buffer.from(response.key,'base64');
  const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:point.subarray(0,32).toString('base64url'),y:point.subarray(32).toString('base64url')},format:'jwk'});
  const authentic=(address,certificate,challenge)=>verify('sha256',
    Buffer.from(['agenda-alldev-discovery-v1',identity.code,challenge,address,certificate].join('\n')),
    {key,dsaEncoding:'ieee-p1363'},Buffer.from(response.signature,'base64'));
  assert.ok(authentic(response.url,response.fingerprint,response.nonce));
  assert.equal(authentic(url.replace('.8','.9'),fingerprint,nonce),false);
  assert.equal(authentic(url,Buffer.alloc(32,43).toString('base64'),nonce),false);
  assert.equal(authentic(url,fingerprint,Buffer.alloc(16,26).toString('base64')),false);
});
