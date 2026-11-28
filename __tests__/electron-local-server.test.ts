import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const {listenLoopback,isAllowedLocalRequest}=require('../electron/local-server')
const {loadHandlers}=require('../scripts/launch/electron-handler-harness.cjs')
const {readBounded}=require('../electron/local-files')
test('local requests reject rebinding hosts, foreign origins and cross-site requests',()=>{
  for(const headers of [{host:'evil.example:3000'},{host:'localhost:3000',origin:'https://evil.example'},{host:'localhost:3000','sec-fetch-site':'cross-site'}]) expect(isAllowedLocalRequest({headers},3000)).toBe(false)
  expect(isAllowedLocalRequest({headers:{host:'localhost:3000',origin:'http://localhost:3000'}},3000)).toBe(true)
})
test('port contention selects a loopback listener and removes stale callbacks',async()=>{
  const occupied=http.createServer(),server=http.createServer()
  const initialListening = server.listeners('listening')
  try {
    await listenLoopback(occupied,0,0)
    const port=(occupied.address() as {port:number}).port
    await listenLoopback(server,port,port+10)
    expect(server.address()).toMatchObject({address:'127.0.0.1'})
    expect((server.address() as {port:number}).port).toBeGreaterThan(port)
    expect(server.listeners('listening')).toEqual(initialListening)
    expect(server.listenerCount('error')).toBe(0)
  } finally { await Promise.all([occupied,server].map(s=>new Promise<void>(r=>s.close(()=>r())))) }
})
test('actual mod asset route blocks traversal/junctions and serves SVG with inert document policy',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'esim-assets-test-'))
  const h=loadHandlers({directory})
  const mod=path.join(directory,'mods/community');fs.mkdirSync(mod,{recursive:true})
  fs.writeFileSync(path.join(mod,'logo.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const outside=path.join(directory,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'secret.png'),'private')
  fs.symlinkSync(outside,path.join(mod,'linked'),'junction')
  const server=http.createServer((req,res)=>{if(!h.serveModAsset(req,res,req.url)) {res.statusCode=404;res.end()} })
  try {
    await listenLoopback(server,0,0);const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`
    for(const route of ['/mod-assets/%2e%2e%2foutside/secret.png','/mod-assets/linked/secret.png','/mod-assets/logo.svg:secret','/mod-assets/%ZZ']) {
      const response=await fetch(url+route);expect(response.status).not.toBe(200);expect(await response.text()).not.toContain('private')
    }
    const response=await fetch(url+'/mod-assets/logo.svg');expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await fetch(url+'/mod-assets/logo.svg',{method:'POST'})).status).toBe(405)
    fs.writeFileSync(path.join(mod,'players.json'),'x'.repeat(1025))
    expect(()=>readBounded(mod,'players.json',1024)).toThrow('Oversized')
  } finally {
    await new Promise<void>(r=>server.close(()=>r()))
    expect(path.dirname(path.resolve(directory))).toBe(path.resolve(os.tmpdir()))
    expect(path.basename(directory)).toMatch(/^esim-assets-test-/)
    fs.rmSync(directory,{recursive:true,force:true})
  }
})
// CROSSCUT-10: the window opens "localhost", which may resolve to ::1 first.
const listenOn=(s:http.Server,port:number,host:string)=>new Promise<void>((resolve,reject)=>{s.once('error',reject);s.listen(port,host,()=>{s.removeListener('error',reject);resolve()})})
const closeAll=(servers:http.Server[])=>Promise.all(servers.map(s=>new Promise<void>(r=>s.listening?s.close(()=>r()):r())))
test('a port held on the IPv6 loopback only is skipped',async()=>{
  const ipv6=http.createServer(),server=http.createServer()
  try {
    try { await listenOn(ipv6,0,'::1') } catch { return } // no IPv6 loopback here: nothing to collide with
    const port=(ipv6.address() as {port:number}).port
    await listenLoopback(server,port,port+10)
    expect(server.address()).toMatchObject({address:'127.0.0.1'})
    expect((server.address() as {port:number}).port).toBeGreaterThan(port)
    expect(server.listenerCount('error')).toBe(0)
  } finally { await closeAll([ipv6,server]) }
})
test('the last port busy on ::1 rejects with EADDRINUSE',async()=>{
  const ipv6=http.createServer(),server=http.createServer()
  try {
    try { await listenOn(ipv6,0,'::1') } catch { return }
    const port=(ipv6.address() as {port:number}).port
    await expect(listenLoopback(server,port,port)).rejects.toMatchObject({code:'EADDRINUSE'})
    expect(server.listening).toBe(false)
  } finally { await closeAll([ipv6,server]) }
})
test('a free port is used as before (127.0.0.1, same port)',async()=>{
  const finder=http.createServer(),server=http.createServer()
  await listenOn(finder,0,'127.0.0.1')
  const port=(finder.address() as {port:number}).port
  await closeAll([finder])
  try {
    await listenLoopback(server,port,port)
    expect(server.address()).toMatchObject({address:'127.0.0.1',port})
  } finally { await closeAll([server]) }
})
// The probe's outcomes with a stand-in for node's net (this machine may have no IPv6).
function withProbe(outcome:(port:number)=>string|null){
  let api:{listenLoopback:typeof listenLoopback}|undefined
  jest.isolateModules(()=>{
    jest.doMock('net',()=>({createServer:()=>{
      const {EventEmitter}=require('node:events')
      const probe=new EventEmitter()
      probe.listen=(port:number,host:string,cb:()=>void)=>{expect(host).toBe('::1');const code=outcome(port);setImmediate(()=>code?probe.emit('error',Object.assign(new Error(code),{code})):cb())}
      probe.close=(cb:()=>void)=>setImmediate(cb)
      return probe
    }}))
    api=require('../electron/local-server')
  })
  jest.dontMock('net')
  return api!
}
test('probe: EADDRINUSE on ::1 moves on, no IPv6 (EAFNOSUPPORT/EADDRNOTAVAIL) changes nothing',async()=>{
  const finder=http.createServer()
  await listenOn(finder,0,'127.0.0.1')
  const port=(finder.address() as {port:number}).port
  await closeAll([finder])
  for(const code of ['EAFNOSUPPORT','EADDRNOTAVAIL']){
    const server=http.createServer()
    try { await withProbe(()=>code).listenLoopback(server,port,port+5); expect(server.address()).toMatchObject({address:'127.0.0.1',port}) }
    finally { await closeAll([server]) }
  }
  const tried:number[]=[]
  const server=http.createServer()
  try {
    await withProbe(p=>{tried.push(p);return p===port?'EADDRINUSE':null}).listenLoopback(server,port,port+5)
    expect(tried.slice(0,2)).toEqual([port,port+1])
    expect((server.address() as {port:number}).port).toBeGreaterThan(port)
  } finally { await closeAll([server]) }
})
