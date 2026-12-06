import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,extname,sep} from 'node:path';
const root=fileURLToPath(new URL('.',import.meta.url));
const port=Number(process.env.HOMEOSIM_PORT||8080);
const host=process.env.HOMEOSIM_HOST||'127.0.0.1';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.md':'text/plain; charset=utf-8'};
const server=createServer(async(req,res)=>{
  try{
    const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname).replaceAll('\\','/');
    if (path === '/aws-config.json' && process.env.CONFIG_ENDPOINT) {
      res.writeHead(302, {Location: process.env.CONFIG_ENDPOINT, 'Cache-Control': 'no-store'});
      res.end();
      return;
    }
    const filename=path==='/methods.md'?fileURLToPath(new URL('../docs/WEB_MODEL_CONTRACT.md',import.meta.url)):resolve(root,'.'+(path==='/'?'/index.html':path));
    if(path!=='/methods.md'&&!filename.startsWith(root.endsWith(sep)?root:root+sep)){res.writeHead(403);res.end('Forbidden');return;}
    const data=await readFile(filename);res.writeHead(200,{'Content-Type':mime[extname(filename)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);
  }catch{res.writeHead(404);res.end('Not found');}
});
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
server.listen(port,host,()=>console.log(`Homeostasis Simulator: http://${host}:${server.address().port}`));
