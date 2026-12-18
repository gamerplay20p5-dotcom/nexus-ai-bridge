/** Página local /pair: QR + aprovação de pedidos. O script é inline com nonce (CSP restrita). */
export function pairPage(nonce: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nexus - Parear dispositivo</title>
<style>
body{font-family:system-ui,Segoe UI,sans-serif;background:#0b0d12;color:#e6e8ee;margin:0;padding:24px;max-width:720px;margin:auto}
h1{margin-top:0}.card{background:#151925;border:1px solid #262c3d;border-radius:12px;padding:18px;margin:14px 0}
.code{font-size:34px;letter-spacing:6px;font-weight:700;font-family:ui-monospace,Consolas,monospace}
button{background:#3d5afe;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:15px;cursor:pointer;margin-right:8px}
button.deny{background:#8a2a3a}button.sec{background:#2a3150}
#qr svg{width:240px;height:240px;background:#fff;border-radius:8px;padding:8px}
small{color:#8b93a7}.req{display:flex;justify-content:space-between;align-items:center;gap:12px}
</style></head><body>
<h1>Parear celular</h1>
<div class="card"><div id="qr"></div><p>Código: <span class="code" id="code">...</span></p>
<p><small id="exp"></small></p><p><small id="url"></small></p>
<button class="sec" id="renew">Gerar novo código</button></div>
<div class="card"><h3>Pedidos pendentes</h3><div id="list"><small>Nenhum pedido.</small></div></div>
<div class="card"><h3>Dispositivos pareados</h3><div id="devs"></div></div>
<script nonce="${nonce}">
const H={'X-Nexus-Client':'local','Content-Type':'application/json'};
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let exp=0;
async function renew(){const r=await fetch('/v1/pairing/start',{method:'POST',headers:H,body:'{}'});const j=await r.json();
 if(!r.ok){$('code').textContent='erro';return}
 $('code').textContent=j.code;exp=j.expiresAt;$('qr').innerHTML=j.qrSvg||'';$('url').textContent=j.url;}
async function refresh(){
 const r=await fetch('/v1/pairing/pending');if(!r.ok)return;const j=await r.json();
 $('list').innerHTML=j.length?'':'<small>Nenhum pedido.</small>';
 for(const p of j){const d=document.createElement('div');d.className='req';
  d.innerHTML='<div><b>'+esc(p.deviceName)+'</b><br><small>'+esc(p.ip||'')+'</small></div><div><button data-a="1">Aprovar</button><button class="deny" data-a="0">Recusar</button></div>';
  d.querySelectorAll('button').forEach(b=>b.onclick=async()=>{await fetch('/v1/pairing/requests/'+p.id+'/'+(b.dataset.a==='1'?'approve':'deny'),{method:'POST',headers:H,body:'{}'});refresh();devs()});
  $('list').appendChild(d)}
 const left=Math.max(0,Math.round((exp-Date.now())/1000));$('exp').textContent=exp?(left>0?'Expira em '+left+'s':'Expirado - gere outro'):'';}
async function devs(){const r=await fetch('/v1/pairing/devices');if(!r.ok)return;const j=await r.json();
 $('devs').innerHTML=j.filter(d=>!d.revokedAt).map(d=>'<div class="req"><span>'+esc(d.name)+'</span><button class="deny" data-id="'+esc(d.id)+'">Revogar</button></div>').join('')||'<small>Nenhum.</small>';
 $('devs').querySelectorAll('button').forEach(b=>b.onclick=async()=>{await fetch('/v1/pairing/devices/'+b.dataset.id,{method:'DELETE',headers:H});devs()})}
$('renew').onclick=renew;renew();devs();setInterval(refresh,2000);setInterval(devs,10000);
</script></body></html>`;
}
