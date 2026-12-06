"""Crawlable HTML views of the published portfolio."""

import json
import os
from html import escape
from pathlib import Path
from re import sub
from string import Template
from xml.sax.saxutils import escape as xml_escape

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse

ABOUT = '/about'
CASE_STUDY = '/writing/harness-over-headcount'
RESTART_BENCHMARK = '/writing/personal-agent-harness-restart-benchmark'
RESTART_TITLE = 'Personal Agent Harness restart benchmark'
RESTART_REVISION = 'dd0a21ef4952334c5b67204aa6228240e18dbf26'
STYLESHEET = '/portfolio-reading.css'
RESUME = '/resume'
SHARE_IMAGE = '/images/alpine-panorama.jpeg'


def public_origin(request):
    return (os.getenv('PUBLIC_ORIGIN') or str(request.base_url)).rstrip('/')


def has_bio(profile):
    return profile.name.strip() not in ('', 'Your name')


def case_study(profile):
    return next((project for project in profile.projects if project.id == 'factory' and project.title.strip()), None)


def link(url, label):
    return f'<a href="{escape(url)}">{escape(label)}</a>'


def description(profile):
    return ' · '.join(field for field in (profile.name, profile.role, profile.focus, profile.location) if field)


def profile_links(profile):
    """Published profile URLs that identify the same person (schema.org sameAs)."""
    return [url for url in (profile.linkedin, profile.github, profile.x) if url]


def x_handle(profile):
    from urllib.parse import urlsplit
    path = urlsplit(profile.x).path.strip('/') if profile.x else ''
    return '@' + path.split('/')[0] if path else ''


def person(profile, origin):
    """Person entity shared by every page so search and answer engines resolve one identity."""
    data = {'@type': 'Person', '@id': origin + ABOUT + '#person', 'name': profile.name, 'url': origin + ABOUT}
    if profile.role:
        data['jobTitle'] = profile.role
    if profile.summary:
        data['description'] = profile.summary
    if profile.location:
        data['homeLocation'] = {'@type': 'Place', 'name': profile.location}
    if profile.career and profile.career[0].company:
        data['worksFor'] = {'@type': 'Organization', 'name': profile.career[0].company}
    if profile.skills:
        data['knowsAbout'] = profile.skills[:20]
    if links := profile_links(profile):
        data['sameAs'] = links
    return data


def json_ld(structured):
    payload = json.dumps(structured, ensure_ascii=False).replace('<', '\\u003c')
    return f'<script type="application/ld+json">{payload}</script>'


def social(origin, path, title, summary, profile=None, kind='website'):
    """Open Graph and Twitter Card tags so shared links render a title, summary and image."""
    tags = {'og:type': kind, 'og:title': title, 'og:description': summary, 'og:url': origin + path,
            'og:image': origin + SHARE_IMAGE, 'og:image:width': '1376', 'og:image:height': '768'}
    if profile and has_bio(profile):
        tags['og:site_name'] = profile.name
    html = ''.join(f'<meta property="{key}" content="{escape(value)}">' for key, value in tags.items())
    twitter = {'twitter:card': 'summary_large_image', 'twitter:title': title, 'twitter:description': summary,
               'twitter:image': origin + SHARE_IMAGE}
    if profile and (handle := x_handle(profile)):
        twitter['twitter:creator'] = handle
    return html + ''.join(f'<meta name="{key}" content="{escape(value)}">' for key, value in twitter.items())


def canonical(origin, path):
    return f'<link rel="canonical" href="{escape(origin + path)}">'


def metadata(origin, path, summary, title='', profile=None, kind='website'):
    return (f'<meta name="description" content="{escape(summary)}">'
            + canonical(origin, path)
            + (social(origin, path, title, summary, profile, kind) if title else '')
            + f'<link rel="stylesheet" href="{STYLESHEET}">')


def homepage_summary(profile, resume=False):
    """Crawlable first render inside #root. React replaces it on mount, so visitors see the app."""
    byline = ' · '.join(field for field in (profile.role, profile.location) if field)
    html = f'<article class="static-summary"><h1>{escape(profile.name)}</h1>'
    if byline:
        html += f'<p>{escape(byline)}</p>'
    if profile.summary:
        html += f'<p>{escape(profile.summary)}</p>'
    if profile.focusLines:
        html += '<ul>' + ''.join(f'<li>{escape(line)}</li>' for line in profile.focusLines) + '</ul>'
    if profile.career:
        html += '<h2>Experience</h2><ul>' + ''.join(
            f'<li>{escape(job.role)} at {escape(job.company)}' + (f' ({escape(job.dates)})' if job.dates else '') + '</li>'
            for job in profile.career) + '</ul>'
    html += '<h2>Read more</h2><ul>' + f'<li>{link(ABOUT, "About " + profile.name)}</li>'
    if resume:
        html += f'<li>{link(RESUME, "Resume")}</li>'
    if project := case_study(profile):
        html += f'<li>{link(CASE_STUDY, project.title)}</li>'
    html += f'<li>{link(RESTART_BENCHMARK, RESTART_TITLE)}</li>'
    for url, label in ((profile.linkedin, 'LinkedIn'), (profile.github, 'GitHub'), (profile.x, 'X')):
        if url:
            html += f'<li>{link(url, label)}</li>'
    return html + '</ul></article>'


def homepage_html(html, profile, origin, resume=False):
    if verification := os.getenv('GOOGLE_SITE_VERIFICATION', '').strip():
        tag = f'<meta name="google-site-verification" content="{escape(verification)}">'
        html = html.replace('</head>', tag + '</head>', 1)
    if not has_bio(profile):
        return html
    plain = f'{profile.name} — {profile.role or "Portfolio"}'
    summary = profile.summary or description(profile)
    html = sub(r'<title>[^<]*</title>', lambda _: f'<title>{escape(plain)}</title>', html, count=1)
    html = sub(r'<meta name="description"[^>]*>', '', html, count=1)
    graph = {'@context': 'https://schema.org', '@graph': [
        {'@type': 'WebSite', '@id': origin + '/#website', 'url': origin + '/', 'name': profile.name},
        {'@type': 'ProfilePage', 'url': origin + '/', 'mainEntity': person(profile, origin)}]}
    html = html.replace('</head>', metadata(origin, '/', summary, plain, profile, 'profile') + json_ld(graph) + '</head>', 1)
    html = html.replace('<div id="root"></div>', f'<div id="root">{homepage_summary(profile, resume)}</div>', 1)
    project = case_study(profile)
    reading = f'<nav class="portfolio-reading" aria-label="Read the portfolio">{link(ABOUT, "About " + profile.name)}'
    if project:
        reading += link(CASE_STUDY, project.title)
    reading += link(RESTART_BENCHMARK, RESTART_TITLE) + '</nav>'
    return html.replace('</body>', reading + '</body>', 1)


def page(origin, path, title, summary, body, structured=None, profile=None, kind='article'):
    data = json_ld(structured) if structured else ''
    return HTMLResponse(f'''<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{escape(title)}</title>{metadata(origin, path, summary, title, profile, kind)}{data}</head>
<body class="reading-page">
<header class="reading-header"><nav aria-label="Portfolio">{link('/', 'Portfolio')}{link(ABOUT, 'About') if path != ABOUT else ''}</nav></header>
<main class="reading-content">{body}</main>
</body></html>''')


def bio_page(profile, project, origin):
    byline = ' · '.join(field for field in (profile.role, profile.location) if field)
    bio = f'<p class="reading-lede">{escape(profile.summary)}</p>' if profile.summary else ''
    focus = f'<p>{escape(profile.focus)}</p>' if profile.focus else ''
    career = ''
    if profile.career:
        entries = ''.join(
            f'<li><h3>{escape(job.role)} at {escape(job.company)}</h3>'
            f'<p class="reading-muted">{escape(job.dates)}</p><p>{escape(job.note)}</p></li>'
            for job in profile.career
        )
        career = f'<section><h2>Experience</h2><ol class="reading-experience">{entries}</ol></section>'
    work = '<section><h2>Engineering writing</h2>'
    if project:
        work += f'<h3>{link(CASE_STUDY, project.title)}</h3><p>{escape(project.description)}</p>'
    work += f'<h3>{link(RESTART_BENCHMARK, RESTART_TITLE)}</h3></section>'
    links = ' · '.join(link(url, label) for url, label in (
        (profile.linkedin, 'LinkedIn profile'), (profile.github, 'GitHub'), (profile.x, 'X')) if url)
    linkedin = f'<p>{links}</p>' if links else ''
    return page(origin, ABOUT, f'{profile.name} — About', description(profile), f'''
<h1>{escape(profile.name)}</h1><p class="reading-byline">{escape(byline)}</p>
{bio}{focus}{linkedin}{work}{career}''',
                {'@context': 'https://schema.org', '@type': 'ProfilePage', 'mainEntity': person(profile, origin)},
                profile, 'profile')


def project_page(profile, project, origin):
    mojo = next((item for item in profile.projects if item.id == 'mojo' and item.url), None)
    source_links = link('/api/public/profile', 'Published portfolio data')
    if mojo:
        source_links += ' · ' + link(mojo.url, 'Mojo product site')
    return page(origin, CASE_STUDY, f'{project.title} — Coding agents and human review', project.description, f'''
<article>
  <header><p class="reading-byline">{escape(project.company)}</p><h1>{escape(project.title)}</h1>
  <p class="reading-lede">{escape(project.description)}</p>
  <p>By {link(ABOUT, profile.name)}</p></header>
  <section><h2>How the coding agents fit into review</h2>
    <p>The team’s Dispatcher put a build agent and a separate review agent in the same workflow. A human approved the work before it could merge.</p>
    <ol class="reading-workflow">
      <li><strong>Build agent</strong><span>Prepares the change.</span></li>
      <li><strong>Review agent</strong><span>Reviews the change before human approval.</span></li>
      <li><strong>Human approval</strong><span>A person makes the decision to merge.</span></li>
    </ol>
  </section>
  <section><h2>What the team measured</h2>
    <p class="reading-result">{escape(project.outcome)}</p><p>{escape(project.detail)}</p>
    <p class="reading-muted">These figures come from the team’s rollout. Merged PRs measure throughput. A fuller comparison would include the dates of both measurement windows, PR size, work mix, quality after merge, and time spent on human review.</p>
  </section>
  <section><h2>Where to start</h2>
    <p>Pick one class of changes. Track merged PRs per week, review rounds, time spent on human review, and cost per merged PR before and after adding the agent reviewer. Keep an eye on rollbacks and follow-up fixes so the throughput numbers have a quality check.</p>
  </section>
  <footer>{source_links}<p>Related work · {link(RESTART_BENCHMARK, RESTART_TITLE)}</p></footer>
</article>''', {'@context': 'https://schema.org', '@type': 'Article', 'headline': project.title,
               'description': project.description, 'author': {'@id': origin + ABOUT + '#person', 'name': profile.name},
               'mainEntityOfPage': origin + CASE_STUDY, 'image': origin + SHARE_IMAGE}, profile)


def restart_benchmark_page(profile, origin):
    template = Path(__file__).with_name('agent_docs') / 'restart-benchmark.html'
    body = Template(template.read_text(encoding='utf-8')).substitute(
        author=link(ABOUT, profile.name), runner_revision=RESTART_REVISION,
    )
    summary = 'An 18-trial Temporal benchmark for AI agent restarts during approval, tool retries and duplicate writes. Includes reproduction steps.'
    return page(origin, RESTART_BENCHMARK, RESTART_TITLE, summary, body, {
        '@context': 'https://schema.org', '@type': 'TechArticle', 'headline': RESTART_TITLE,
        'author': {'@type': 'Person', '@id': origin + ABOUT + '#person', 'name': profile.name, 'url': origin + ABOUT},
        'mainEntityOfPage': origin + RESTART_BENCHMARK, 'description': summary, 'image': origin + SHARE_IMAGE,
    }, profile)


def resume_head(html, profile, origin, headline):
    """Canonical, share tags and Person data for the separately rendered HTML resume."""
    title = f'{profile.name} — Resume'
    structured = {'@context': 'https://schema.org', '@type': 'ProfilePage', 'url': origin + RESUME,
                  'mainEntity': person(profile, origin)}
    tags = canonical(origin, RESUME) + social(origin, RESUME, title, headline or description(profile), profile, 'profile') + json_ld(structured)
    return html.replace('</head>', tags + '</head>', 1)


def mount_public_pages(app, get_portfolio, has_resume=lambda: False):
    @app.api_route(ABOUT, methods=['GET', 'HEAD'], include_in_schema=False)
    def about(request: Request):
        profile = get_portfolio()
        if not has_bio(profile):
            raise HTTPException(404, 'No public bio is published.')
        return bio_page(profile, case_study(profile), public_origin(request))

    @app.api_route(CASE_STUDY, methods=['GET', 'HEAD'], include_in_schema=False)
    def harness_case_study(request: Request):
        profile = get_portfolio()
        project = case_study(profile)
        if not has_bio(profile) or not project:
            raise HTTPException(404, 'No case study is published.')
        return project_page(profile, project, public_origin(request))

    @app.api_route(RESTART_BENCHMARK, methods=['GET', 'HEAD'], include_in_schema=False)
    def restart_benchmark(request: Request):
        profile = get_portfolio()
        if not has_bio(profile):
            raise HTTPException(404, 'No benchmark is published.')
        return restart_benchmark_page(profile, public_origin(request))

    @app.get(STYLESHEET, include_in_schema=False)
    def styles():
        return FileResponse(Path(__file__).with_name('portfolio-reading.css'), media_type='text/css')

    @app.api_route('/sitemap.xml', methods=['GET', 'HEAD'], include_in_schema=False)
    def sitemap(request: Request):
        origin = public_origin(request)
        profile = get_portfolio()
        paths = ['/', '/agents']
        if has_bio(profile):
            paths.extend((ABOUT, RESTART_BENCHMARK))
            if case_study(profile):
                paths.append(CASE_STUDY)
            if has_resume():
                paths.append(RESUME)
        urls = ''.join(f'<url><loc>{xml_escape(origin + path)}</loc></url>' for path in paths)
        return PlainTextResponse('<?xml version="1.0" encoding="UTF-8"?>'
                                 '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
                                 f'{urls}</urlset>', media_type='application/xml')


def llms_about(profile):
    """Who the site is about, ahead of the API index, for LLMs that read llms.txt first."""
    if profile is None or not has_bio(profile):
        return ''
    text = f'# {profile.name}\n\n'
    if byline := ' · '.join(field for field in (profile.role, profile.focus, profile.location) if field):
        text += f'> {byline}\n\n'
    if profile.summary:
        text += profile.summary.strip() + '\n\n'
    if profile.skills:
        text += 'Expertise: ' + ', '.join(profile.skills[:20]) + '\n\n'
    text += f'## About\n- [About {profile.name}]({ABOUT}): Biography, experience and writing.\n'
    text += f'- [Resume]({RESUME}): Full HTML resume.\n'
    if project := case_study(profile):
        text += f'- [{project.title}]({CASE_STUDY}): {project.description}\n'
    text += f'- [{RESTART_TITLE}]({RESTART_BENCHMARK}): An 18-trial Temporal benchmark for AI agent restarts.\n'
    for url, label in ((profile.linkedin, 'LinkedIn'), (profile.github, 'GitHub'), (profile.x, 'X')):
        if url:
            text += f'- [{label}]({url})\n'
    return text + '\n'
