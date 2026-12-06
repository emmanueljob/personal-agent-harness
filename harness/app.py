import asyncio
import contextlib
import os
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from .store import Store
from .runner import local_worker
from .durable import temporal_dispatcher
from .models import settings
from .public_access import PublicAccess, public_only, admit_turn
from .portfolio import Portfolio
from .personalization import resolve, public_profile, position_portfolio
from .bookshelf import Shelf, ImportInput, Selection, BookEdit
from .web_tools import provider as web_provider

store = Store()


@asynccontextmanager
async def lifespan(app):
    app.state.public_store = store
    from .observability import initialize
    initialize(store)
    from .crm_imports import resume as resume_crm_imports
    resume_crm_imports(store)
    executor = os.getenv("EXECUTOR", "local")
    if executor not in ("local", "temporal"):
        raise RuntimeError("EXECUTOR must be local or temporal")
    if settings()['agent_runtime']=='deepagents' and executor!='temporal':
        raise RuntimeError('Deep Agents runtime requires EXECUTOR=temporal.')
    from .gmail_connection import worker as gmail_worker
    mail_task=asyncio.create_task(gmail_worker(store))
    task = asyncio.create_task(temporal_dispatcher(store) if executor == "temporal" else local_worker(store))
    try:
        async with contextlib.AsyncExitStack() as stack:
            await stack.enter_async_context(app.state.agent_mcp_manager().run())
            await stack.enter_async_context(app.state.admin_mcp_lifespan())
            await stack.enter_async_context(app.state.grok_mcp_lifespan())
            yield
    finally:
        mail_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await mail_task
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="Personal Agent Harness", lifespan=lifespan)
from .model_bridge import install as install_model_bridge
install_model_bridge(app)
from .owner_session import OwnerSessionMiddleware, mount as mount_owner_session
app.add_middleware(OwnerSessionMiddleware, get_store=lambda: store)
mount_owner_session(app, lambda: store)
app.add_middleware(PublicAccess)
from .visits import router as visits_router
app.include_router(visits_router)

@app.get("/contact.css", include_in_schema=False)
def contact_styles():
    return FileResponse(Path(__file__).with_name("contact.css"), media_type="text/css")
frontend_dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if (frontend_dist / "assets").exists():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="frontend-assets")


@app.get('/images/alpine-panorama.jpeg', include_in_schema=False)
def alpine_background():
    path = frontend_dist / 'images' / 'alpine-panorama.jpeg'
    if not path.is_file():
        raise HTTPException(404, 'Theme image is not built.')
    return FileResponse(path, media_type='image/jpeg')


def owner(authorization: str = Header(default="")):
    if public_only():
        raise HTTPException(404, "Owner workspace is available only in the local edition.")
    token = os.getenv("OWNER_TOKEN", "")
    if not token or not secrets.compare_digest(authorization, "Bearer " + token):
        raise HTTPException(401, "Private workspace requires OWNER_TOKEN.")


def studio_owner(authorization: str = Header(default="")):
    if not public_only():
        return owner(authorization)
    token = os.getenv('OWNER_STUDIO_TOKEN','')
    if not token:
        raise HTTPException(404, 'Owner studio is unavailable.')
    if not secrets.compare_digest(authorization.encode(), ('Bearer '+token).encode()):
        raise HTTPException(401, 'Enter your owner password.')


from .observability import install as install_observability
install_observability(app, studio_owner)
from .admin import mount_admin
mount_admin(app, lambda:store, studio_owner)
from .grok_connection import mount_grok
mount_grok(app, lambda:store, studio_owner)
from .crm import mount as mount_crm
mount_crm(app, lambda:store, studio_owner)
from .correspondence import mount as mount_correspondence
mount_correspondence(app,lambda:store,studio_owner)
from .command_center import mount as mount_command_center
mount_command_center(app, lambda:store, studio_owner)
from .helper_delegation import mount as mount_helpers
mount_helpers(app, lambda:store, studio_owner)
from .command_actions import mount as mount_command_actions
mount_command_actions(app, lambda:store, studio_owner)
from .cloud_browser import mount as mount_cloud_browser
mount_cloud_browser(app,lambda:store,studio_owner)


def access(ident, authorization):
    rows = store.query("SELECT * FROM threads WHERE id=?", (ident,))
    if not rows:
        raise HTTPException(404, "Thread not found")
    if rows[0]["mode"] == "private":
        owner(authorization)
    return rows[0]


class ThreadInput(BaseModel):
    mode: str = "public"


class TurnInput(BaseModel):
    model_choice: Literal['default','openai','qwen'] = 'default'
    prompt: str = Field(min_length=1, max_length=16000)
    profile_key: str = Field(default='default', max_length=80)
    request_id: str | None = Field(default=None, min_length=1, max_length=128)


class ProfileInput(BaseModel):
    body: str = Field(max_length=50000)


class RoutineInput(TurnInput):
    interval_seconds: int = Field(ge=60, le=31536000)


@app.get("/hi/{slug}", include_in_schema=False)
@app.get("/r/{code}", include_in_schema=False)
@app.get("/admin", include_in_schema=False)
@app.get("/")
def index(request: Request):
    from .agent_surfaces import AGENT_NOTICE
    from .public_pages import homepage_html, public_origin
    path = frontend_dist / "index.html" if (frontend_dist / "index.html").exists() else Path(__file__).parent / "index.html"
    html = path.read_text()
    if '</head>' not in html:
        html = html.replace('<html lang="en">', '<html lang="en"><head>', 1).replace('<main>', '</head><body><main>', 1).replace('</html>', '</body></html>')
    if request.url.path != '/admin' and 'id="agent-entry"' not in html:
        html = html.replace('<body>', '<body>'+AGENT_NOTICE, 1)
    if request.url.path == '/admin':
        html = html.replace(AGENT_NOTICE, '')
        return HTMLResponse(html, headers={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'})
    if request.url.path == '/':
        html = homepage_html(html, portfolio(), public_origin(request), resume_published())
    import json
    bootstrap = visitor_profile(request)
    payload = json.dumps(bootstrap).replace('<', '\\u003c')
    html = html.replace('</head>', '<script id="personalization" type="application/json">'+payload+'</script></head>')
    return HTMLResponse(html, headers={'Cache-Control': 'private, no-store'})


@app.get("/healthz")
def health():
    import socket
    store.query('SELECT 1')
    if os.getenv('EXECUTOR') == 'temporal':
        try:
            host, port = os.getenv('TEMPORAL_ADDRESS', 'localhost:7233').rsplit(':', 1)
            with socket.create_connection((host, int(port)), timeout=1):
                pass
        except OSError:
            raise HTTPException(503, 'Worker services are starting.')
    return {'status':'ok'}


@app.get("/api/status")
def status():
    config = settings()
    from .models import qwen_available
    return {"qwen_available": qwen_available(), "openai_available":bool(os.getenv("OPENAI_API_KEY")), "public_only": public_only(), "owner_studio": bool(os.getenv("OWNER_STUDIO_TOKEN")) if public_only() else True, "model_configured": config["configured"], "model": config["model"], "provider": config["provider"], "agent_runtime":config['agent_runtime'], "executor": os.getenv("EXECUTOR", "local"), "knowledge_backend": store.brain.backend, "knowledge_fallback_policy":"same-scope-canonical-files-when-index-busy" if store.brain.backend == 'gbrain' else None, "web_search_provider": web_provider(), "profile_configured": not store.profile("public").startswith("Profile not configured")}


@app.get('/api/library/{kind}/{ident}')
def media_item(kind: str, ident: str):
    from .media_library import catalog
    if kind not in ('book', 'podcast'):
        raise HTTPException(422, 'Choose book or podcast.')
    item = next((r for r in catalog(store.brain) if r['kind']==kind and r['id']==ident), None)
    if item is None:
        raise HTTPException(404, 'Published source not found.')
    return item


@app.get('/api/library')
def media_library(query: str = '', kind: str = 'all', notes_only: bool = False, show: str = '', limit: int = 24, offset: int = 0):
    from .media_library import search_media
    try:
        return search_media(store.brain, query, kind, notes_only, show, limit, offset)
    except ValueError as error:
        raise HTTPException(422, 'Use a short query and valid library filters.') from error


@app.get("/api/tools")
def tool_catalog():
    from .agent import plugins
    return [{"name": t.name, "description": t.description} for t in plugins.tools({"mode": "public", "store": store})]


def resume_published():
    from .resume import resume_info
    try:
        return bool(resume_info(store.brain)['html_url'])
    except (OSError, ValueError):
        return False


@app.get('/resume', include_in_schema=False)
def html_resume(request: Request):
    from .public_pages import has_bio, public_origin, resume_head
    from .resume_data import load_resume_data
    from .resume_html import render_resume
    body=render_resume(store.brain)
    if body is None:raise HTTPException(404,'No HTML resume is published.')
    profile=portfolio()
    if has_bio(profile):
        data=load_resume_data(store.brain)
        body=resume_head(body, profile, public_origin(request), data.headline if data else '')
    return HTMLResponse(body,headers={'Cache-Control':'no-store'})


@app.get('/resume.css', include_in_schema=False)
def resume_styles():
    return FileResponse(Path(__file__).with_name('resume.css'),media_type='text/css')


@app.get('/api/resume')
def resume_metadata():
    from .resume import resume_info
    return resume_info(store.brain)


@app.get('/resume.pdf', include_in_schema=False)
def resume_download():
    from .resume import published_resume
    body = published_resume(store.brain)
    if body is None:
        raise HTTPException(404, 'No resume is published.')
    return Response(body, media_type='application/pdf', headers={
        'Content-Disposition': 'attachment; filename="resume.pdf"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
    })


@app.get('/api/brain-map')
def brain_map():
    from .brain_map import public_map
    return JSONResponse(public_map(store.brain), headers={'Cache-Control': 'no-store'})


@app.get("/api/portfolio", response_model=Portfolio)
def portfolio():
    return position_portfolio(Portfolio.model_validate(store.brain.public_portfolio()))


def visitor_profile(request):
    from .outreach import link_id
    slug = request.path_params.get('slug')
    code = (link_id(slug) or 'invalid-clean-link') if slug is not None else request.path_params.get('code') or request.headers.get('x-outreach-link','')
    if code:
        from .outreach import link_tags
        # Explicit invalid/revoked/deleted links must not restore a saved profile.
        params = link_tags(code) or {'utm_content':''}
        return {**public_profile(resolve(params)), 'outreach_code':code}
    return public_profile(resolve(request.query_params, request.headers.get('x-portfolio-profile','')))


@app.get('/api/personalization')
def personalization(request: Request):
    return JSONResponse(visitor_profile(request), headers={'Cache-Control': 'private, no-store'})


@app.post("/api/threads")
def create_thread(body: ThreadInput, request: Request, authorization: str = Header(default="")):
    if body.mode not in ("public", "private"):
        raise HTTPException(422, "Choose public or private")
    if body.mode == "private":
        owner(authorization)
    thread = store.thread(body.mode)
    if public_only():
        with store.connect() as db:
            db.execute('INSERT INTO visitor_threads VALUES (?,?)', (thread['id'], request.state.visitor_hash))
    return thread


@app.get("/api/threads/{ident}")
def thread(ident: str, authorization: str = Header(default="")):
    data = access(ident, authorization)
    import json
    calls = []
    for row in store.query("SELECT r.* FROM tool_results r JOIN turns t ON r.turn_id=t.id WHERE t.thread_id=? ORDER BY t.created,r.rowid", (ident,)):
        result = json.loads(row["body"])
        call = {"turn_id": row["turn_id"], "name": row["tool"], "sources": [{"title": s["title"], "url": s["url"]} for s in result.get("sources", [])], "fetched_at": result.get("fetched_at")}
        if row['tool'] == 'browse_bookshelf' and result.get('status') == 'ok':
            # Revalidate against today's public selection, even for historical turns.
            published = {b['id']: b for b in Shelf(store.brain).read('public')['books']}
            ids = [i for i in result.get('ui_action',{}).get('book_ids',[])[:8] if i in published]
            call['ui_action'] = {'type':'bookshelf_selection','book_ids':ids}
            call['books'] = [{'id':i,'title':published[i]['title']} for i in ids]
        calls.append(call)
    turns = store.query("SELECT t.*,COALESCE(c.choice,'default') AS model_choice,s.body AS saved_context FROM turns t LEFT JOIN turn_model_choice c ON c.turn_id=t.id LEFT JOIN execution_context s ON s.turn_id=t.id WHERE t.thread_id=? ORDER BY t.created", (ident,))
    for turn in turns:
        snapshot = turn.pop('saved_context')
        config = json.loads(snapshot).get('config',{}) if snapshot else {}
        turn['provider'] = config.get('provider')
        turn['model'] = config.get('model')
    return {**data, "tool_calls": calls, "turns": turns, "artifacts": store.query("SELECT * FROM artifacts WHERE thread_id=?", (ident,)), "events": store.query("SELECT e.* FROM events e JOIN turns t ON e.turn_id=t.id WHERE t.thread_id=? ORDER BY e.id DESC LIMIT 200", (ident,))[::-1]}


@app.get("/api/profiles/{mode}", dependencies=[Depends(owner)])
def read_profile(mode: str):
    if mode not in ("public", "private"):
        raise HTTPException(422)
    return {"body": store.profile(mode)}


@app.post("/api/threads/{ident}/turns", status_code=202)
def enqueue(ident: str, body: TurnInput, request: Request, authorization: str = Header(default="")):
    access(ident, authorization)
    turn_id = str(uuid.uuid5(uuid.NAMESPACE_URL, ident + ":" + body.request_id)) if body.request_id else None
    if turn_id:
        existing = store.query("SELECT prompt FROM turns WHERE id=?", (turn_id,))
        if existing and existing[0]["prompt"] != body.prompt:
            raise HTTPException(409, "request_id was already used for another prompt")
    if turn_id and existing:
        choices = store.query('SELECT choice FROM turn_model_choice WHERE turn_id=?',(turn_id,))
        if (choices[0]['choice'] if choices else 'default') != body.model_choice:
            raise HTTPException(409, 'request_id was already used for another model choice')
    else:
        try:
            configured = settings(body.model_choice)['configured']
        except ValueError as error:
            raise HTTPException(503, str(error)) from error
        if not configured:
            raise HTTPException(503, 'This model is not configured.')
    if public_only() and len(body.prompt) > 2000:
        raise HTTPException(422, 'Please keep demo questions under 2,000 characters.')
    if not turn_id or not store.query('SELECT id FROM turns WHERE id=?', (turn_id,)):
        admit_turn(store, request)
    turn_id = store.enqueue(ident, body.prompt, turn_id, profile_key=body.profile_key, model_choice=body.model_choice)
    return {"id": turn_id, "status": store.query("SELECT status FROM turns WHERE id=?", (turn_id,))[0]["status"], "workflow_id": store.workflow_id(turn_id)}


@app.post("/api/turns/{ident}/retry", status_code=202)
def retry(ident: str, request: Request, authorization: str = Header(default="")):
    rows = store.query("SELECT * FROM turns WHERE id=?", (ident,))
    if not rows:
        raise HTTPException(404)
    access(rows[0]["thread_id"], authorization)
    admit_turn(store, request)
    changed = store.retry(ident)
    if not changed:
        raise HTTPException(409, "Only failed turns can be retried")
    return {"id": ident}


@app.put("/api/profiles/{mode}", dependencies=[Depends(owner)])
def profile(mode: str, body: ProfileInput):
    if mode not in ("public", "private"):
        raise HTTPException(422)
    store.set_profile(mode, body.body)
    return {"saved": True}


class NoteInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    body: str = Field(min_length=1, max_length=30000)
    scope: str = "private"


@app.post("/api/brain/notes", dependencies=[Depends(owner)])
def add_note(body: NoteInput):
    if body.scope not in ("public", "private"):
        raise HTTPException(422, "Choose public or private")
    return store.brain.add_note(body.title, body.body, body.scope)


# All write/review routes use the local owner boundary, including when a caller
# knows a valid token for the separately deployed public-only edition.
from .learning import Learning, Annotation, Revision, Conflict


def learning_call(operation):
    try:
        return operation()
    except Conflict as error:
        raise HTTPException(409, str(error))
    except KeyError:
        raise HTTPException(404, "Note, source or reply not found.")
    except ValueError as error:
        raise HTTPException(422, str(error))


@app.get("/api/owner/learning", dependencies=[Depends(studio_owner)])
def learning_inventory():
    return Learning(store.brain).inventory()


@app.post("/api/owner/learning", dependencies=[Depends(studio_owner)])
def save_learning(body: Annotation):
    return learning_call(lambda: Learning(store.brain).save(body,store))


@app.get("/api/owner/training-data", dependencies=[Depends(studio_owner)])
def training_data():
    from fastapi.responses import JSONResponse
    return JSONResponse(Learning(store.brain).training_data(),
                        headers={"Cache-Control": "no-store"})


@app.post("/api/owner/learning/{ident}/publish", dependencies=[Depends(studio_owner)])
def publish_learning(ident: str, body: Revision):
    return learning_call(lambda: Learning(store.brain).publish(ident,body.revision))


@app.delete("/api/owner/learning/{ident}/publication", dependencies=[Depends(studio_owner)])
def withdraw_learning(ident: str):
    Learning(store.brain).remove(ident,public_only=True)
    return {"withdrawn": True}


@app.delete("/api/owner/learning/{ident}", dependencies=[Depends(studio_owner)])
def forget_learning(ident: str):
    Learning(store.brain).remove(ident)
    return {"forgotten": True}


@app.post("/api/threads/{ident}/routines", dependencies=[Depends(owner)])
def routine(ident: str, body: RoutineInput):
    rows = store.query("SELECT mode FROM threads WHERE id=?", (ident,))
    if not rows or rows[0]["mode"] != "private":
        raise HTTPException(422, "Routines require a private thread")
    rid = str(uuid.uuid4())
    with store.connect() as db:
        db.execute("INSERT INTO routines VALUES (?,?,?,?,?,1)", (rid, ident, body.prompt, body.interval_seconds, time.time() + body.interval_seconds))
    return {"id": rid}


@app.get("/api/routines", dependencies=[Depends(owner)])
def routines():
    return store.query("SELECT * FROM routines ORDER BY next_run")


@app.post("/api/routines/{ident}/trigger", dependencies=[Depends(owner)], status_code=202)
def trigger_routine(ident: str):
    rows = store.query("SELECT * FROM routines WHERE id=? AND enabled=1", (ident,))
    if not rows:
        raise HTTPException(404, "Enabled routine not found")
    r = rows[0]
    return {"id": store.enqueue(r["thread_id"], r["prompt"])}


@app.delete("/api/routines/{ident}", dependencies=[Depends(owner)])
def disable(ident: str):
    with store.connect() as db:
        db.execute("UPDATE routines SET enabled=0 WHERE id=?", (ident,))
    return {"disabled": True}


@app.get("/api/bookshelf")
def public_bookshelf():
    from .media_library import published_books
    return {"books": published_books(store.brain)}


@app.get("/api/owner/bookshelf", dependencies=[Depends(owner)])
def private_bookshelf():
    return Shelf(store.brain).inventory()


@app.post("/api/owner/bookshelf/import", dependencies=[Depends(owner)])
def import_bookshelf(body: ImportInput):
    return Shelf(store.brain).ingest(body)


@app.put("/api/owner/bookshelf/{ident}", dependencies=[Depends(owner)])
def edit_book(ident: str, body: BookEdit):
    try:
        return Shelf(store.brain).edit(ident, body)
    except KeyError:
        raise HTTPException(404, "Book not found")
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/api/owner/bookshelf/publish", dependencies=[Depends(owner)])
def publish_bookshelf(body: Selection):
    try:
        return Shelf(store.brain).publish(body)
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.get("/api/bookshelf/spine/{ident}")
def spine_asset(ident: str):
    import re
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", ident):
        raise HTTPException(404)
    public = Shelf(store.brain).read("public")
    if not any(b["id"] == ident and b.get("spine") for b in public["books"]):
        raise HTTPException(404)
    root = store.brain.scope("public") / "bookshelf-assets"
    if root.is_symlink():
        raise HTTPException(404)
    for suffix, mime in (("jpg", "image/jpeg"), ("png", "image/png"), ("webp", "image/webp")):
        p = root / (ident + "." + suffix)
        if p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(root.resolve()):
            return FileResponse(p, media_type=mime, headers={"Cache-Control":"private, max-age=0, must-revalidate"})
    raise HTTPException(404)


@app.get("/api/bookshelf/cover/{ident}")
def cover_asset(ident: str):
    import re
    import httpx
    from urllib.parse import urlparse
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", ident):
        raise HTTPException(404)
    book = next((b for b in Shelf(store.brain).read('public')['books'] if b['id'] == ident), None)
    if not book or not book.get('cover'):
        raise HTTPException(404)
    url = urlparse(book['cover'])
    if url.scheme != 'https' or url.hostname != 'm.media-amazon.com' or url.username or url.password or url.query:
        raise HTTPException(404)
    root = store.brain.scope('public') / 'bookshelf-covers'
    if root.is_symlink():
        raise HTTPException(404)
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    # Key by source URL too, so an owner's later cover change cannot reuse an old jacket.
    import hashlib
    key = ident + '-' + hashlib.sha256(book['cover'].encode()).hexdigest()[:16]
    p = root / (key + '.jpg')
    if p.is_symlink():
        raise HTTPException(404)
    if not p.is_file():
        try:
            with httpx.stream('GET', book['cover'], timeout=12, follow_redirects=False) as response:
                response.raise_for_status()
                chunks, size = [], 0
                for chunk in response.iter_bytes():
                    size += len(chunk)
                    if size > 5_000_000:
                        raise ValueError('Image exceeds limit')
                    chunks.append(chunk)
            data = b''.join(chunks)
            if not data.startswith(b'\xff\xd8'):
                raise ValueError('Not a JPEG cover')
            tmp = root / ('.cover-' + uuid.uuid4().hex)
            tmp.write_bytes(data)
            tmp.chmod(0o600)
            tmp.replace(p)
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, 'Cover image unavailable')
    return FileResponse(p, media_type='image/jpeg', headers={'Cache-Control':'private, max-age=0, must-revalidate'})


from .admin_mcp import mount_admin_mcp
mount_admin_mcp(app, lambda: store)
from .public_pages import mount_public_pages
mount_public_pages(app, portfolio, lambda: resume_published())
from .agent_surfaces import mount_agent_surfaces
mount_agent_surfaces(app, lambda: store, portfolio)
