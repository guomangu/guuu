#!/usr/bin/env python3
"""Local browser smoke test for the native GUUU worker in a candidate JAR.

Clicking the test button sends a synthetic title and an intentionally invalid
token to the public TMDb API. No account or media files are used.
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZipFile

setup=r'''<!doctype html><meta charset=utf-8><title>Native GUUU smoke</title><h1>Native GUUU smoke</h1><button id="run">Run native worker test</button><button id="clean">Remove test worker</button><pre id="result">Ready</pre>
<script>
document.querySelector('#clean').onclick=async()=>{
 const registrations=await navigator.serviceWorker.getRegistrations();
 for(const reg of registrations){
  const worker=reg.active||reg.waiting||reg.installing;
  if(reg.scope===location.origin+'/' && worker && new URL(worker.scriptURL).pathname==='/guuu-sw-sandbox.js') await reg.unregister();
 }
 await caches.delete('BrowserCache_v2');
 document.querySelector('#result').textContent='Test worker removed';
};
document.querySelector('#run').onclick=async()=>{
 const out=document.querySelector('#result'); out.textContent='Starting';
 try {
  const reg=await navigator.serviceWorker.register('/guuu-sw-sandbox.js',{scope:'/'});
  await navigator.serviceWorker.ready;
  if(!navigator.serviceWorker.controller) await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
  const c=new MessageChannel(), id='0123456789abcdef0123456789abcdef';
  const enc=new TextEncoder();
  c.port1.onmessage=({data})=>{
   if(!data || !data.filePath) return;
   const path=enc.encode(data.filePath+data.requestId), mime=enc.encode('text/html');
   const body=enc.encode(`<!doctype html><meta charset=utf-8><title>Native Media Center</title><script>
    (async()=>{let results={};try{
     for(const [name,path] of [['invalid','/guuu-tmdb/3/search/movie?query=Synthetic&language=fr-FR&extra=bad'],['valid','/guuu-tmdb/3/search/movie?query=Synthetic&language=fr-FR']]){
      const r=await fetch(path,{headers:{Authorization:'Bearer synthetic-invalid-token-1234567890'},credentials:'omit'});
      results[name]=r.status;
     }
    }catch(e){results.error=String(e)} parent.postMessage({type:'result',results},location.origin)})();
   <\/script>`);
   const msg=new Uint8Array(1+1+path.length+1+mime.length+1+body.length);
   let i=0;msg[i++]=0;msg[i++]=path.length;msg.set(path,i);i+=path.length;msg[i++]=mime.length;msg.set(mime,i);i+=mime.length;msg[i++]=0;msg.set(body,i);
   c.port1.postMessage(msg);
  };
  window.addEventListener('message',e=>{if(e.origin===location.origin && e.data.type==='result')out.textContent=JSON.stringify(e.data.results)});
  reg.active.postMessage({headers:{'Content-Disposition':"attachment; filename*=UTF-8''peergos_guuu"},instance:{id,tile:false}},[c.port2]);
  const frame=document.createElement('iframe');frame.src='/modules/peergos-mediacenter/assets/index.html?pgi='+id;document.body.append(frame);
 }catch(e){out.textContent=String(e)}
};
</script>'''
CACHE_ASSETS = {
    "/sandbox.html", "/sandbox.js", "/print-preview.html", "/print-preview.js",
    "/purify.min.js", "/purify.min.js.map", "/StreamSaver-sandbox.js",
    "/worker-sandbox.html", "/init-sw-sandbox.js",
}
POLICY = {
    "Content-Type": "text/javascript",
    "Cache-Control": "no-store",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self' 'unsafe-inline'; "
        "connect-src 'self' https://api.themoviedb.org;"
    ),
    "Connection-Allowlist": '("https://api.themoviedb.org/*" response-origin)',
}


def serve(script, port):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/guuu-sw-sandbox.js":
                body, headers = script, POLICY
            elif path == "/setup":
                body, headers = setup.encode(), {"Content-Type": "text/html", "Cache-Control": "no-store"}
            elif path in CACHE_ASSETS:
                # The native worker precaches these assets during installation.
                body, headers = b"/* synthetic cache asset */", {"Content-Type": "text/javascript"}
            else:
                self.send_error(404)
                return
            self.send_response(200)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        print(f"Open http://127.0.0.1:{server.server_port}/setup and click Run native worker test.", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jar", required=True, type=Path)
    parser.add_argument("--port", type=int, default=18893)
    args = parser.parse_args()
    with ZipFile(args.jar) as archive:
        script = archive.read("webroot/apps/sandbox/guuu-sw-sandbox.js")
    serve(script, args.port)
