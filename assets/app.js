(function(){'use strict';
var data=window.SKYOWN_MENU, root=document.getElementById('root');if(!data)return;
var table=new URLSearchParams(location.search).get('table')||'01', kitchen=location.pathname.toLowerCase().endsWith('kitchen.html');
var kitchenFilter='open';
var key='skyown-orders-v1', sessionKey='skyown-guest-'+table, session=JSON.parse(sessionStorage.getItem(sessionKey)||'null');
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function all(){try{return JSON.parse(localStorage.getItem(key)||'[]')}catch(e){return []}}
function save(x){localStorage.setItem(key,JSON.stringify(x));window.dispatchEvent(new Event('skyown-update'))}
function frame(content,admin){root.innerHTML='<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN"><div><b>SKYOWN</b><small>كافيه ومطعم ونادي فروسية</small></div><nav><a href="'+(admin?'./?table='+encodeURIComponent(table):'kitchen.html')+'">'+(admin?'المنيو':'شاشة المطبخ')+'</a><a href="manager.html">شاشة الإدارة</a></nav></header>'+content+'</main>'}
function enter(){frame('<section class="welcome"><span class="eyebrow">SKY TOWN · DIGITAL MENU</span><h1>أهلاً بيكم في Sky Town</h1><p>اكتب رقم الطاولة واسمك لبدء الطلب.</p><form id="join"><label>رقم الطاولة<input name="table" required maxlength="8" value="'+esc(table)+'" placeholder="مثال: 01"></label><label>اسمك<input name="name" required maxlength="35" placeholder="مثال: مريم"></label><button class="primary">الدخول</button></form></section>');root.querySelector('#join').onsubmit=function(e){e.preventDefault();var f=new FormData(e.currentTarget);table=f.get('table').trim();sessionKey='skyown-guest-'+table;session={table:table,name:f.get('name').trim(),cart:[]};sessionStorage.setItem(sessionKey,JSON.stringify(session));customer()}}
function customer(){if(!session){enter();return}var sections=data.sections, chips=sections.map(function(s){return '<a href="#s-'+esc(s.id)+'">'+esc(s.ar)+'</a>'}).join('');var body=sections.map(function(s){return '<section class="category" id="s-'+esc(s.id)+'"><h2>'+esc(s.ar)+' <small>'+esc(s.en)+'</small></h2>'+s.items.map(function(i){var id=s.id+'-'+i[0]+'-'+i[2];return '<article class="item"><div><b>'+esc(i[0])+'</b><small>'+esc(i[1])+'</small>'+(i[4]?'<small>'+esc(i[4])+'</small>':'')+'</div><strong>'+i[2]+' ج.م</strong><button class="add" data-name="'+esc(i[0])+'" data-id="'+esc(id)+'" data-price="'+i[2]+'">+</button></article>'}).join('')+'</section>'}).join('');
frame('<div class="greeting"><span>طاولة '+esc(table)+' · '+esc(session.name)+'</span><b>ضيف '+esc(session.name)+'</b><button class="switch-guest" id="switchGuest">دخول باسم آخر</button></div><nav class="cats">'+chips+'</nav><div class="menu">'+body+'</div><aside class="cartbar"><span id="sum">السلة فاضية</span><button class="primary" id="send">إرسال الطلب للمطبخ</button></aside>');
root.querySelector('#switchGuest').onclick=function(){sessionStorage.removeItem(sessionKey);session=null;enter()};
function paint(){sessionStorage.setItem(sessionKey,JSON.stringify(session));var n=session.cart.reduce(function(a,i){return a+i.qty},0),sum=session.cart.reduce(function(a,i){return a+i.price*i.qty},0);root.querySelector('#sum').textContent=n? n+' أصناف · '+sum+' ج.م':'السلة فاضية'}
root.querySelectorAll('.add').forEach(function(b){b.onclick=function(){var x=session.cart.find(function(i){return i.id===b.dataset.id});if(x)x.qty++;else session.cart.push({id:b.dataset.id,name:b.dataset.name,price:+b.dataset.price,qty:1});paint()}});
root.querySelector('#send').onclick=function(){if(!session.cart.length)return alert('ضيف صنف للسلة الأول');var orders=all(),now=new Date().toISOString();orders.push({id:'O'+Date.now().toString().slice(-7),table:table,guest:session.name,items:session.cart.map(function(i){return Object.assign({},i)}),status:'new',created:now});save(orders);session.cart=[];paint();alert('طلبك وصل للمطبخ باسم '+session.name)};
var existing=all().filter(function(o){return o.table===table});if(existing.length&&existing.every(function(o){return o.status==='closed'}))root.querySelector('.cartbar').insertAdjacentHTML('beforebegin','<section class="finish"><b>الحساب اتقفل، شكرًا لزيارتكم!</b><p>يسعدنا تقييم تجربتكم على Google Maps.</p><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=Sky+Town+Egypt">قيّم تجربتك</a></section>')
}
function dashboard(){
function render(){
var orders=all(),tables={};
orders.forEach(function(o){(tables[o.table]||(tables[o.table]=[])).push(o)});
var keys=Object.keys(tables).sort(function(a,b){var na=Number(a),nb=Number(b);return Number.isFinite(na)&&Number.isFinite(nb)?na-nb:a.localeCompare(b)});
function isClosed(t){return tables[t].every(function(o){return o.status==='closed'})}
var openKeys=keys.filter(function(t){return !isClosed(t)}),closedKeys=keys.filter(isClosed);
var shown=kitchenFilter==='open'?openKeys:kitchenFilter==='closed'?closedKeys:keys;
var content=shown.map(function(t){var list=tables[t],closed=isClosed(t),total=list.reduce(function(a,o){return a+o.items.reduce(function(b,i){return b+i.price*i.qty},0)},0);return '<section class="ticket"><header><div><span class="eyebrow">TABLE</span><h2>طاولة '+esc(t)+'</h2></div><b class="badge '+(closed?'done':'live')+'">'+(closed?'مقفولة':'مفتوحة')+'</b></header>'+list.map(function(o){var statusLabel={new:'جديد',accepted:'مقبول',preparing:'قيد التحضير',ready:'جاهز',served:'تم التقديم',closed:'تم التقديم'}[o.status]||o.status;return '<div class="order"><h3>'+esc(o.guest)+' <small>· '+new Date(o.created).toLocaleTimeString('ar-EG',{hour:'2-digit',minute:'2-digit'})+'</small><span class="badge '+(o.status==='new'?'new':o.status==='ready'?'ready':'live')+'">'+statusLabel+'</span></h3><ul>'+o.items.map(function(i){return '<li><span>'+i.qty+' × '+esc(i.name)+'</span><b>'+i.qty*i.price+' ج.م</b></li>'}).join('')+'</ul>'+(o.status==='closed'?'':'<button data-id="'+esc(o.id)+'" data-action="'+(o.status==='new'?'ready':'served')+'">'+(o.status==='new'?'تأكيد الطلب':'تأكيد التقديم')+'</button>')+'</div>'}).join('')+'<footer><strong>إجمالي الطاولة: '+total+' ج.م</strong>'+(closed?'':'<button class="primary close" data-table="'+esc(t)+'">إغلاق الحساب</button>')+'</footer></section>'}).join('');
var empty=keys.length?(kitchenFilter==='open'?'لا توجد طاولات مفتوحة حاليًا.':'لا توجد طاولات مطابقة للفلتر.'):'مفيش طلبات لسه. الطلبات الجديدة هتظهر هنا.';
var filters='<nav class="table-filters" aria-label="فلترة حالة الطاولات">'+[['open','مفتوحة',openKeys.length],['closed','مقفولة',closedKeys.length],['all','الكل',keys.length]].map(function(f){return '<button type="button" class="filter-chip '+(kitchenFilter===f[0]?'selected':'')+'" data-filter="'+f[0]+'" aria-pressed="'+(kitchenFilter===f[0])+'">'+f[1]+' <b>'+f[2]+'</b></button>'}).join('')+'</nav>';
frame('<section class="dashhead"><span class="eyebrow">LIVE SERVICE</span><h1>شاشة إدارة الطلبات</h1><p>طلبات العملاء مجمعة حسب الطاولة، مع اسم صاحب كل طلب.</p></section>'+filters+'<div class="tickets">'+(content||'<section class="empty">'+empty+'</section>')+'</div>',true);
root.querySelectorAll('[data-filter]').forEach(function(b){b.onclick=function(){kitchenFilter=b.dataset.filter;render()}});
root.querySelectorAll('.order button').forEach(function(b){b.onclick=function(){var a=all();a.forEach(function(o){if(o.id===b.dataset.id)o.status=b.dataset.action});save(a)}});
root.querySelectorAll('.close').forEach(function(b){b.onclick=function(){var a=all();a.forEach(function(o){if(o.table===b.dataset.table)o.status='closed'});save(a)}})
}
render();window.addEventListener('storage',render);window.addEventListener('skyown-update',render);setInterval(render,5000)
}
if(kitchen)dashboard();else customer();
}());

