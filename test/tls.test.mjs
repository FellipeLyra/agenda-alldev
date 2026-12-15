import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
test('o assistente Windows gera um certificado aceito pelo servidor HTTPS', {
  skip:process.platform!=='win32',timeout:25000
},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'agenda-lan-cert-'));
  const scripts=join(folder,'installer');
  const data=join(folder,'dados');
  const script=join(scripts,'Configurar-Rede.ps1');
  let server;
  let exited;
  t.after(async()=>{
    if(server && server.exitCode===null && server.signalCode===null) { server.kill(); await exited; }
    rmSync(folder,{recursive:true,force:true});
  });
  mkdirSync(scripts);
  copyFileSync(join(root,'installer','Configurar-Rede.ps1'),script);
  const probe=createServer();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  execFileSync(powershell,['-NoProfile','-ExecutionPolicy','Bypass','-File',script,'-NomeServidor',
    'agenda-teste','-EnderecoIP','127.0.0.1','-Porta',String(port)],{timeout:15000,windowsHide:true});
  const certificate=new X509Certificate(readFileSync(join(data,'agenda-publico.cer')));
  assert.equal(certificate.ca,false);
  assert.equal(certificate.checkHost('localhost'),'localhost');
  assert.equal(certificate.checkIP('127.0.0.1'),'127.0.0.1');
  server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,ALLDEV_DATA:data,
    ALLDEV_HOST:'127.0.0.1',ALLDEV_PORT:'0',ALLDEV_LOCAL_CONTROL:'0'},stdio:['ignore','pipe','pipe']});
  exited=once(server,'exit');
  let stderr='';
  server.stderr.on('data',data=>stderr+=data);
  const origin=await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.once('exit',()=>reject(new Error(stderr)));
    server.stdout.on('data',chunk=>{
      const match=String(chunk).match(/https:\/\/127\.0\.0\.1:\d+/);
      if(match) resolve(match[0]);
    });
  });
  const health=await new Promise((resolve,reject)=>{
    const request=get(origin+'/api/health',{ca:certificate.toString()},response=>{
      const chunks=[];
      response.on('data',chunk=>chunks.push(chunk));
      response.on('error',reject);
      response.on('end',()=>{
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch(error) { reject(error); }
      });
    });
    request.on('error',reject);
  });
  assert.equal(health.product,'Agenda Alldev');
  assert.equal(health.secure,true);
});
