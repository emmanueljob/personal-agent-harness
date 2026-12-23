import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState, type CSSProperties} from 'react';
import './bookshelf.css';
import {spineLabel} from './book-labels';
import './book-scene3d.css';
import {bindingColor} from './book-binding';
import {walnutVeneer} from './shelf-wood';
import './reading-room.css';
const loadBookScene=()=>import('./book-scene3d');
const BookScene3D=lazy(loadBookScene);
// The shelf as one 3D scene. It is used for the spine view; the markup below remains for the cover gallery,
// the owner's preview, and whenever WebGL is unavailable or lost.
const ShelfStage=lazy(()=>import('./shelf3d/shelf-stage'));
export type BookOrigin={x:number;y:number;width:number;height:number;face:'spine'|'cover'};
export type Book={id:string;title:string;author:string;source:string;cover:string;spine?:{url:string;source:string;width:number;height:number;points:[number,number][]}|null;sample:boolean;status:string;category:string;comment:string;comment_source:string;recommendation:string;note_tags?:string[]};
type Inventory={books:Book[];selected:string[];revision:string;complete?:boolean};
type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
function shelfWidth(book:Book,index:number){
 const height=202+(index*17)%48;if(!book.spine)return 32+(index*7)%16;
 const p=book.spine.points;const distance=(a:number,b:number)=>Math.hypot(p[a][0]-p[b][0],p[a][1]-p[b][1]);
 return Math.max(22,Math.min(42,height*(distance(0,1)+distance(2,3))/(distance(0,3)+distance(1,2))));
}
// Project the four photographed spine corners onto the physical book face.
// This renders the original image; it never fabricates a publisher spine.
function SpinePhoto({spine}:{spine:NonNullable<Book['spine']>}){
 const ref=useRef<HTMLSpanElement>(null);const [matrix,setMatrix]=useState('');
 useEffect(()=>{const el=ref.current;if(!el)return;const update=()=>{const w=el.clientWidth,h=el.clientHeight;const target=[[0,0],[w,0],[w,h],[0,h]];const rows:number[][]=[];
 spine.points.forEach(([x,y],i)=>{const [u,v]=target[i];rows.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v])});
 for(let col=0;col<8;col++){let pivot=col;for(let row=col+1;row<8;row++)if(Math.abs(rows[row][col])>Math.abs(rows[pivot][col]))pivot=row;[rows[col],rows[pivot]]=[rows[pivot],rows[col]];const n=rows[col][col];if(Math.abs(n)<1e-10)return;for(let j=col;j<9;j++)rows[col][j]/=n;for(let row=0;row<8;row++)if(row!==col){const f=rows[row][col];for(let j=col;j<9;j++)rows[row][j]-=f*rows[col][j]}}const [a,b,c,d,e,f,g,j]=rows.map(row=>row[8]);setMatrix('matrix3d('+[a,d,0,g,b,e,0,j,0,0,1,0,c,f,0,1].join(',')+')')};update();const observer=new ResizeObserver(update);observer.observe(el);return()=>observer.disconnect()},[spine]);
 return <span className="real-spine-photo" ref={ref} aria-hidden="true"><img src={spine.url} alt="" loading="lazy" referrerPolicy="no-referrer" style={{width:spine.width,height:spine.height,transform:matrix,visibility:matrix?'visible':'hidden'}} onError={e=>{e.currentTarget.parentElement!.style.display='none';e.currentTarget.parentElement!.parentElement!.classList.remove('has-real-spine')}}/></span>
}

export function Bookshelf({books,ask,preview=false,selection,clearSelection,enabled=true}:{books:Book[];ask:(q:string)=>void;preview?:boolean;selection?:string[]|null;clearSelection?:()=>void;enabled?:boolean}){
 const [view,setView]=useState<'spines'|'covers'>(()=>localStorage.getItem('afterhours-shelf-view')==='covers'?'covers':'spines');
 const [query,setQuery]=useState(''); const [filter,setFilter]=useState('all');const [active,setActive]=useState<Book|null>(null);const [opened,setOpened]=useState(false);const [returning,setReturning]=useState(false);const deferredAsk=useRef<null|(()=>void)>(null);const [origin,setOrigin]=useState<BookOrigin>({x:0,y:100,width:30,height:240,face:'spine'});const [inspecting,setInspecting]=useState(false);const [renderedId,setRenderedId]=useState<string|null>(null);const hoverTimer=useRef<ReturnType<typeof setTimeout>|null>(null);const modal=useRef(false);const restoringFocus=useRef(false);const activeRef=useRef(active);activeRef.current=active;const inspectRef=useRef(inspecting);inspectRef.current=inspecting;const dialog=useRef<HTMLDialogElement>(null);const opener=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{if(selection){setQuery('');setFilter('all')}},[selection]);
 const visible=books.filter(b=>(!selection||selection.includes(b.id))&&(filter==='all'||b.category===filter)&&(b.title+' '+b.author+' '+b.comment+' '+(b.note_tags||[]).join(' ')).toLowerCase().includes(query.toLowerCase()));
 const room=useRef<HTMLElement>(null);
 const [flat,setFlat]=useState(false);const spatial=!preview&&!flat&&view==='spines';const [request,setRequest]=useState<{id:string;serial:number;at:number}|null>(null);
 const [wood,setWood]=useState('none');
 useEffect(()=>{if(enabled&&visible.length&&!spatial)setWood(walnutVeneer())},[enabled,visible.length,spatial]);
 const shelfCase=useRef<HTMLDivElement>(null);const [shelfWidthPx,setShelfWidthPx]=useState(1020);
 useLayoutEffect(()=>{const el=shelfCase.current;if(!el)return;const measure=()=>{const style=getComputedStyle(el);setShelfWidthPx(el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))};measure();const observer=new ResizeObserver(measure);observer.observe(el);return()=>observer.disconnect()},[view,visible.length]);
 const shelfCapacity=Math.max(3,1+Math.floor((shelfWidthPx-(shelfWidthPx<520?116:180)-28)/43));
 const shelfCount=Math.max(1,Math.ceil(visible.length/shelfCapacity));
 const shelfRows=Array.from({length:shelfCount},(_,row)=>{const base=Math.floor(visible.length/shelfCount),extra=visible.length%shelfCount,start=row*base+Math.min(row,extra);return {start,books:visible.slice(start,start+base+(row<extra?1:0))}});
 useLayoutEffect(()=>{if(active&&view==='spines'){const current=shelfCase.current?.querySelector<HTMLButtonElement>('[data-book-id="'+active.id+'"]');if(current)opener.current=current}},[shelfCount,active?.id,view]);
 useLayoutEffect(()=>{const el=dialog.current;if(!el)return;if(!active){if(el.open)el.close();modal.current=false;return}if(el.open&&modal.current!==inspecting)el.close();if(!el.open){if(inspecting)el.showModal();else el.setAttribute('open','')}modal.current=inspecting},[active,inspecting]);
 useEffect(()=>()=>{if(hoverTimer.current)clearTimeout(hoverTimer.current)},[]);
 // Warm the renderer and only the jackets near the viewport, before a pointer reaches them.
 useEffect(()=>{if(!enabled||spatial)return;const timer=setTimeout(()=>{void loadBookScene()},500);const seen=new Set<string>();const queue:string[]=[];let pending=0,stopped=false;const drain=()=>{while(pending<2&&queue.length&&!stopped){const url=queue.shift()!;pending++;fetch(url).catch(()=>{}).finally(()=>{pending--;drain()})}};const observer=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){const id=(e.target as HTMLElement).dataset.bookId;if(id&&!seen.has(id)){seen.add(id);queue.push('/api/bookshelf/cover/'+id);drain()}observer.unobserve(e.target)}},{rootMargin:'200px'});if(!preview)room.current?.querySelectorAll<HTMLElement>('.book-spine[data-has-cover="true"]').forEach(el=>observer.observe(el));return()=>{clearTimeout(timer);observer.disconnect();stopped=true}},[books,view,preview,enabled,spatial]);
 const clearHover=()=>{if(hoverTimer.current){clearTimeout(hoverTimer.current);hoverTimer.current=null}};
 const begin=(book:Book,el:HTMLButtonElement,inspect=false)=>{clearHover();if(inspectRef.current&&!inspect)return;const same=activeRef.current?.id===book.id;opener.current=el;if(!same){const rect=(el.querySelector('.gallery-jacket')??el).getBoundingClientRect();setOrigin({x:rect.left+rect.width/2,y:rect.top+rect.height/2,width:rect.width,height:rect.height,face:el.dataset.face==='cover'?'cover':'spine'});setRenderedId(null);setOpened(false)}setReturning(false);setActive(book);if(inspect)setInspecting(true);void loadBookScene()};
 useEffect(()=>{if(!spatial)return;const handler=(event:Event)=>{const id=(event as CustomEvent).detail?.book_id;if(!enabled||typeof id!=='string'){window.dispatchEvent(new CustomEvent('portfolio:book-opened',{detail:{book_id:id,error:'Published book is not visible on the shelf.'}}));return}setRequest(last=>({id,serial:(last?.serial??0)+1,at:performance.now()}))};window.addEventListener('portfolio:open-book',handler);return()=>window.removeEventListener('portfolio:open-book',handler)},[enabled,spatial]);
 useEffect(()=>{if(preview||spatial)return;const handler=(event:Event)=>{const id=(event as CustomEvent).detail?.book_id;const book=books.find(b=>b.id===id);const element=Array.from(room.current?.querySelectorAll<HTMLButtonElement>('[data-book-id]')??[]).find(el=>el.dataset.bookId===id);if(!enabled||!book||!element){window.dispatchEvent(new CustomEvent('portfolio:book-opened',{detail:{book_id:id,error:'Published book is not visible on the shelf.'}}));return}begin(book,element,true);setOpened(true)};window.addEventListener('portfolio:open-book',handler);return()=>window.removeEventListener('portfolio:open-book',handler)},[books,enabled,view,selection,spatial]);
 useEffect(()=>{if(active&&inspecting&&dialog.current?.open)window.dispatchEvent(new CustomEvent('portfolio:book-opened',{detail:{book_id:active.id}}))},[active,inspecting]);
 const keepHover=()=>{clearHover();if(!inspectRef.current)setReturning(false)};
 const leave=()=>{clearHover();if(opener.current===document.activeElement&&opener.current?.matches(':focus-visible'))return;if(!inspectRef.current)hoverTimer.current=setTimeout(()=>{if(!inspectRef.current)setReturning(true)},110)};
 const finishClose=()=>{const wasInspecting=inspectRef.current;if(modal.current)dialog.current?.close();else dialog.current?.removeAttribute('open');setActive(null);setRenderedId(null);setInspecting(false);setOpened(false);setReturning(false);modal.current=false;if(wasInspecting){restoringFocus.current=true;opener.current?.focus({preventScroll:true});restoringFocus.current=false;}const pending=deferredAsk.current;deferredAsk.current=null;pending?.()};
 const close=()=>{clearHover();if(active)setReturning(true);else finishClose()};
 const askActive=()=>{if(!active)return;const title=active.title;deferredAsk.current=()=>ask('What has the owner said about “'+title+'”? Use the recorded reading notes and attribute any comments. If no personal comment is recorded, say so.');close()};
 useEffect(()=>{if(!enabled)finishClose()},[enabled]);
 const controls=(book:Book)=>({
   'data-book-id':book.id,
   'aria-label':'Inspect '+book.title+' by '+book.author,
   onPointerEnter:(event:React.PointerEvent<HTMLButtonElement>)=>{
     if(event.pointerType!=='mouse'||inspecting)return;
     const el=event.currentTarget;
     clearHover();
     hoverTimer.current=setTimeout(()=>{if(el.isConnected&&el.matches(':hover'))begin(book,el)},210);
   },
   onPointerLeave:leave,
   onFocus:(event:React.FocusEvent<HTMLButtonElement>)=>{if(!restoringFocus.current&&event.currentTarget.matches(':focus-visible'))begin(book,event.currentTarget)},
   onBlur:leave,
   onClick:(event:React.MouseEvent<HTMLButtonElement>)=>begin(book,event.currentTarget,true),
 });
 const jacket=(book:Book)=><>
   <span className="cloth-jacket" aria-hidden="true"><strong>{spineLabel(book.title)}</strong><i/><small>{book.author}</small></span>
   {book.cover&&<img src={preview?book.cover:'/api/bookshelf/cover/'+book.id} loading="lazy" alt="" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.hidden=true}}/>}
 </>;
 return <section ref={room} id={preview?undefined:'reading-room'} className="reading-room library-room" style={{'--walnut':wood} as CSSProperties} aria-label={preview?'Private bookshelf preview':'Bookshelf'}>
 <header className="library-title"><div>{preview&&<span className="eyebrow">Private shelf preview</span>}<h2>The reading <em>room.</em></h2><p>Choose a book to explore its cover and reading notes.</p></div>
 <span className="library-count">{books.length} {books.length===1?'volume':'volumes'}</span></header>
 {selection&&<div className="shelf-agent-selection" role="status"><span>{selection.length} {selection.length===1?'book':'books'} selected by the agent</span><button onClick={clearSelection}>Show all books</button></div>}
 <div className="library-toolbar">
   <div className="shelf-filters" role="group" aria-label="Book categories">{['all','work','personal'].map(f=><button key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}>{f==='all'?'All books':f==='work'?'Work & ideas':'Other worlds'}</button>)}</div>
   <label className="library-search"><span aria-hidden="true"/><input type="search" aria-label="Search books" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search the shelf"/></label>
   <div className="library-views" role="group" aria-label="Bookshelf view">{(['spines','covers'] as const).map(v=><button key={v} title={v==='spines'?'Shelf view':'Cover gallery'} aria-label={v==='spines'?'Spines':'Covers'} aria-pressed={view===v} onClick={()=>{setView(v);localStorage.setItem('afterhours-shelf-view',v)}}><i className={'view-icon '+v} aria-hidden="true"/></button>)}</div>
 </div>
 {visible.length===0?<div className="shelf-empty"><h3>{books.length?'No matching books':'The shelf is empty'}</h3>{books.length>0&&<p>Try another title, author, or category.</p>}</div>
 :view==='covers'?<div className="cover-gallery">{visible.map(b=><button {...controls(b)} data-face="cover" className={'gallery-book '+(renderedId===b.id?'book-away':'')} key={b.id} style={{'--book-color':bindingColor(b.id)} as CSSProperties}>
   <span className="gallery-jacket">{jacket(b)}<span className="gallery-gloss"/>{b.sample&&<span className="gallery-sample">Sample</span>}</span><strong>{b.title.split(':')[0]}</strong><small>{b.author}</small></button>)}</div>
 :spatial?<Suspense fallback={<div className="book-scene-loading" role="status">Preparing the reading room…</div>}><ShelfStage books={visible} ask={ask} enabled={enabled} request={request} onUnavailable={()=>setFlat(true)}/></Suspense>
 :<div className="shelf-case walnut-case" ref={shelfCase} data-shelf-capacity={shelfCapacity}>
   {shelfRows.map(({books:rowBooks,start},row)=>{
     // Show one jacket alongside the spines. Keep the catalog and keyboard order identical.
     const reverse=row%2===1;
     const firstJacket=(reverse?[...rowBooks].reverse():rowBooks).findIndex(b=>Boolean(b.cover));
     const front=reverse?rowBooks.length-1-Math.max(0,firstJacket):Math.max(0,firstJacket);
     return <div className="shelf-row walnut-bay" key={row}>
       <span className="case-light" aria-hidden="true"/><div className="shelf-books">{rowBooks.map((b,i)=>{
         const face=i===front;
         const style={'--book-color':bindingColor(b.id),'--book-height':(202+((start+i)*17)%48)+'px','--packed-natural-width':shelfWidth(b,i)+'px','--spine-label-length':Math.max(1,spineLabel(b.title).length)} as CSSProperties;
         return <button {...controls(b)} data-has-cover={!!b.cover} data-face={face?'cover':'spine'} key={b.id} style={style}
             className={(face?'display-book':'book-spine binding-'+i%3+(b.spine?' has-real-spine':''))+(renderedId===b.id?' book-away':'')}>
           {face?<>{jacket(b)}{b.sample&&<span className="gallery-sample">Sample</span>}</>:<>{b.spine&&<SpinePhoto spine={b.spine}/>}
           <span className="binding-bands" aria-hidden="true"/><strong>{spineLabel(b.title)}</strong><span className="binding-sign" aria-hidden="true">◇</span>{b.sample&&<span className="binding-sample">Sample</span>}</>}
         </button>
       })}</div>
       <div className="shelf-plank"><span> {String(start+1).padStart(2,'0')} – {String(start+rowBooks.length).padStart(2,'0')} </span></div>
     </div>
   })}
 </div>}
 <p className="shelf-footnote">Reading status and recommendations are recorded inside each book. Samples are labeled.</p>
 <dialog ref={dialog} className={'book-dialog book-theatre continuous-theatre '+(inspecting?'is-inspecting ':'is-hovering ')+(opened?'is-open':'is-closed')} style={{'--pull-x':origin.x+'px','--pull-y':origin.y+'px'} as CSSProperties} aria-label={active?active.title+" — book details":"Book details"} onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>{active&&<>
 <div className="theatre-topline"><span className="eyebrow">{active.title}</span><button className="close-button" aria-label="Return book to shelf" onClick={close}>×</button></div>
 <Suspense fallback={<div className="book-scene-loading" role="status">Preparing the reading room…</div>}><BookScene3D key={active.id} book={active} opened={opened} returning={returning} inspecting={inspecting} origin={origin} getSourceRect={()=>(opener.current?.querySelector('.gallery-jacket')??opener.current)?.getBoundingClientRect()??null} onPreviewEnter={keepHover} onPreviewLeave={leave} onInspect={()=>{if(opener.current)begin(active,opener.current,true)}} onReady={()=>setRenderedId(active.id)} onOpen={()=>setOpened(true)} onReturned={finishClose} onAsk={askActive}/></Suspense>
 <div className="theatre-controls"><button className="book-action" disabled={returning} onClick={()=>setOpened(!opened)}>{opened?'Close the book':'Open the book'} <span>{opened?'↶':'↗'}</span></button><button className="return-to-shelf" disabled={returning} onClick={close}>Return to shelf</button></div>
 </>}</dialog>
 </section>
}
export function ShelfStudio({api,onPublished}:{api:Api;onPublished:()=>void}){
 const [data,setData]=useState<Inventory|null>(null),[selected,setSelected]=useState<string[]>([]),[query,setQuery]=useState(''),[notice,setNotice]=useState(''),[edit,setEdit]=useState<Book|null>(null),[preview,setPreview]=useState(false),[review,setReview]=useState(false),[busy,setBusy]=useState(false);
 const [inventoryMode,setInventoryMode]=useState<'available'|'shelf'|'all'>('available'),[showSamples,setShowSamples]=useState(false);
 const [adding,setAdding]=useState(false),[newTitle,setNewTitle]=useState(''),[newAuthor,setNewAuthor]=useState(''),[newCategory,setNewCategory]=useState('work'),[newComment,setNewComment]=useState(''),[newCover,setNewCover]=useState('');
 const load=async()=>{setBusy(true);try{const d=await api('/owner/bookshelf');setData(d);setSelected(d.selected);setNotice('Private inventory loaded. Nothing changes publicly until you apply a reviewed selection.')}catch(e){setNotice((e as Error).message)}finally{setBusy(false)}};
 useEffect(()=>{void load()},[]);
 const published=new Set(data?.selected||[]);
 const available=data?.books.filter(b=>!published.has(b.id)&&!b.id.startsWith('owner-'))||[];
 const matches=data?.books.filter(b=>(inventoryMode==='available'?!published.has(b.id)&&!b.id.startsWith('owner-'):inventoryMode==='shelf'?published.has(b.id):true)&&(showSamples||!b.sample)&&(b.title+' '+b.author+' '+b.category).toLowerCase().includes(query.toLowerCase()))||[];
 const additions=data?.books.filter(b=>selected.includes(b.id)&&!published.has(b.id))||[];
 const removals=(data?.selected||[]).filter(id=>!selected.includes(id));
 const toggle=(id:string)=>{setSelected(s=>s.includes(id)?s.filter(x=>x!==id):[...s,id]);setReview(false)};
 const saveEdit=async()=>{if(!edit)return;setBusy(true);try{const d=await api('/owner/bookshelf/'+edit.id,'PUT',{category:edit.category,status:edit.status,comment:edit.comment,comment_source:edit.comment_source||'Owner studio',recommendation:edit.recommendation});setData(d);setEdit(null);setReview(false);setNotice('Private draft saved. Review and apply your selection to update visitors.')}catch(e){setNotice((e as Error).message)}finally{setBusy(false)}};
 return <div className="shelf-studio"><h3>What’s still in your Kindle?</h3><p>Browse the books that aren’t on your shelf yet. Check the ones you want to add, then review your picks. Your current shelf stays selected.</p><button className="inline-button" disabled={busy} onClick={()=>void load()}>Load private library ↗</button><button className="inline-button" onClick={()=>setAdding(!adding)}>{adding?'Cancel new book':'Add a book +'}</button>{adding&&<form className="book-editor" onSubmit={async e=>{e.preventDefault();setBusy(true);try{const id='owner-'+crypto.randomUUID();const d=await api('/owner/bookshelf/import','POST',{source:'Owner studio',complete:data?.complete||false,books:[{id,title:newTitle,author:newAuthor,source:'Owner-added metadata',category:newCategory,cover:newCover,comment:newComment,comment_source:newComment?'Owner studio':''}]});setData(d);setSelected(s=>[...(data?s:d.selected),id]);setReview(false);setAdding(false);setNewTitle('');setNewAuthor('');setNewComment('');setNewCover('');setNotice('Book added to your private draft and selected. Review and apply to show it on the shelf.')}catch(err){setNotice((err as Error).message)}finally{setBusy(false)}}}><h3>Make room for another book.</h3><label>Title<input required maxLength={1000} value={newTitle} onChange={e=>setNewTitle(e.target.value)}/></label><label>Author<input maxLength={500} value={newAuthor} onChange={e=>setNewAuthor(e.target.value)}/></label><label>Category<select value={newCategory} onChange={e=>setNewCategory(e.target.value)}><option value="work">Work & ideas</option><option value="personal">Other worlds</option><option value="unclassified">Unclassified</option></select></label><label>Your comment (optional)<textarea maxLength={4000} rows={3} value={newComment} onChange={e=>setNewComment(e.target.value)}/></label><label>Kindle cover URL (optional)<input type="url" value={newCover} onChange={e=>setNewCover(e.target.value)} placeholder="https://m.media-amazon.com/…"/></label><button className="solid-button" type="submit" disabled={busy||!newTitle.trim()}>Add to selection</button></form>}<details><summary className="inline-button">Import metadata JSON</summary><label>Import a metadata JSON file<input type="file" accept="application/json,.json" onChange={async e=>{const file=e.target.files?.[0];if(!file)return;setBusy(true);try{const input=JSON.parse(await file.text());const d=await api('/owner/bookshelf/import','POST',input);setData(d);setSelected(d.selected);setNotice('Imported privately. Review your selection below.')}catch(err){setNotice((err as Error).message)}finally{setBusy(false);e.target.value=''}}}/></label></details>
 {data&&<><p className="system-note">{data.books.length} imported · {data.books.filter(b=>b.sample).length} samples · {selected.length} selected<br/>{data.complete?'Library loaded to the end in the browser.':'Import may be incomplete.'} Library presence does not prove reading or recommendation.</p><div className="curation-actions"><button className="inline-button" onClick={()=>{setSelected(data.books.filter(b=>b.category==='work'&&!b.sample).map(b=>b.id));setReview(false)}}>Draft all work books</button><button className="inline-button" onClick={()=>{setSelected([]);setReview(false)}}>Clear selection</button><button className="inline-button" onClick={()=>setPreview(!preview)}>{preview?'Hide':'Show'} private 3D preview</button></div>
 <div className="library-picker-summary"><strong>{available.filter(b=>!b.sample).length}<span>more Kindle books</span></strong><p>{available.filter(b=>b.sample).length} samples are hidden by default. These are from the saved Kindle import.</p></div>
 <div className="library-picker-tabs" role="group" aria-label="Library inventory view">{([['available','Not on shelf',available.filter(b=>showSamples||!b.sample).length],['shelf','On your shelf',data.selected.length],['all','Entire library',data.books.filter(b=>showSamples||!b.sample).length]] as const).map(([mode,label,count])=><button key={mode} aria-pressed={inventoryMode===mode} onClick={()=>setInventoryMode(mode)}>{label}<span>{count}</span></button>)}</div>
 <div className="library-picker-filters"><label htmlFor="curation-search">Find a book<input id="curation-search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search title or author…"/></label><label className="library-sample-switch"><input type="checkbox" checked={showSamples} onChange={e=>setShowSamples(e.target.checked)}/>Include Kindle samples</label></div>
 <div className="library-batch-actions"><span>{matches.length} books shown</span><button className="inline-button" onClick={()=>{setSelected(s=>Array.from(new Set([...s,...matches.map(b=>b.id)])));setReview(false)}}>Check all shown</button>{additions.length>0&&<button className="inline-button" onClick={()=>{setSelected(s=>s.filter(id=>published.has(id)));setReview(false)}}>Clear new picks</button>}</div>
 <div className="library-picker-grid">{matches.map(b=><article key={b.id} className={'library-pick '+(selected.includes(b.id)?'is-picked':'')}><label><input type="checkbox" aria-label={'Add '+b.title+' to shelf'} checked={selected.includes(b.id)} onChange={()=>toggle(b.id)}/><span className="library-pick-cover">{b.cover?<img src={b.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.display='none'}}/>:<span>{spineLabel(b.title)}</span>}</span><span className="library-pick-info"><strong>{b.title}</strong><small>{b.author}</small><span className="library-pick-tag">{b.sample?'Kindle sample':published.has(b.id)?'On your shelf':selected.includes(b.id)?'Selected to add':'Not on shelf'}</span></span></label><button className="library-pick-edit" onClick={()=>setEdit({...b})}>Edit details ↗</button></article>)}</div>
 {!matches.length&&<p className="system-note">No books match these filters.</p>}
 <div className="library-selection-bar" role="status"><div><strong>{additions.length} to add{removals.length?' · '+removals.length+' to remove':''}</strong><small>{selected.length} books will be on your shelf</small></div><button className="solid-button" disabled={busy||(!additions.length&&!removals.length)} onClick={()=>{setReview(true);requestAnimationFrame(()=>document.querySelector('.publish-review')?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'}))}}>Review picks ↗</button></div>

 {edit&&<div className="book-editor"><h3>{edit.title}</h3><label>Category<select value={edit.category} onChange={e=>setEdit({...edit,category:e.target.value})}><option value="work">Work</option><option value="personal">Personal</option><option value="unclassified">Unclassified</option></select></label><label>Reading status<input value={edit.status} maxLength={100} onChange={e=>setEdit({...edit,status:e.target.value})}/></label><label>Recommendation<input value={edit.recommendation} maxLength={100} onChange={e=>setEdit({...edit,recommendation:e.target.value})}/></label><label>Your actual comment<textarea rows={4} maxLength={4000} value={edit.comment} onChange={e=>setEdit({...edit,comment:e.target.value})}/></label><label>Attribution<input maxLength={300} value={edit.comment_source} onChange={e=>setEdit({...edit,comment_source:e.target.value})}/></label><button className="solid-button" disabled={busy} onClick={()=>void saveEdit()}>Save private draft</button><button className="inline-button" onClick={()=>setEdit(null)}>Cancel</button></div>}
 {preview&&<Bookshelf books={data.books.filter(b=>selected.includes(b.id))} preview ask={()=>setNotice('Use the public bookshelf to ask the visitor agent after applying your selection.')}/>}
 {review&&<div className="publish-review"><h3>Review your shelf changes.</h3><p>{additions.length} additions · {removals.length} removals · {selected.length} books on the resulting shelf. Your other books remain private.</p>{removals.length>0&&<p>Removing: {data.books.filter(b=>removals.includes(b.id)).map(b=>b.title).join('; ')}</p>}{additions.map(b=><article key={b.id}><strong>{b.title}</strong><p>{b.author} · {b.category}{b.sample?' · SAMPLE':''}<br/>Reading: {b.status} · Recommendation: {b.recommendation}</p><p>{b.comment||'No personal comment.'}{b.comment&&<small> — {b.comment_source}</small>}</p></article>)}<button className="solid-button" disabled={busy||!!edit} onClick={async()=>{setBusy(true);try{await api('/owner/bookshelf/publish','POST',{ids:selected,revision:data.revision});onPublished();setData({...data,selected:[...selected]});setReview(false);setNotice('Public shelf updated with your reviewed selection.')}catch(e){setNotice((e as Error).message)}finally{setBusy(false)}}}>Add picks and apply shelf changes</button></div>}</>}{notice&&<p role="status">{notice}</p>}
 </div>
}
