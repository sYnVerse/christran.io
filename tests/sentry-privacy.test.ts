import { describe, expect, it } from 'vitest';
import {
  RESTRICTIVE_DATA_COLLECTION,
  createServerTracesSampler,
  isScannerProbePath,
  resolveSentryRelease,
  scrubBreadcrumb,
  scrubEvent,
  scrubSpan,
  stripUrlQueryAndHash,
} from '../src/lib/sentry-privacy';

describe('sentry-privacy', () => {
  it('explicitly disables all 11 Sentry v11 dataCollection categories', () => {
    expect(RESTRICTIVE_DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });

  it('strips URL query parameters and hash fragments', () => {
    expect(stripUrlQueryAndHash('')).toBe('');
    expect(stripUrlQueryAndHash('https://christran.io/posts')).toBe(
      'https://christran.io/posts',
    );
    expect(stripUrlQueryAndHash('https://christran.io/posts?token=abc#sec')).toBe(
      'https://christran.io/posts',
    );
    expect(stripUrlQueryAndHash('/api/search?q=secret#frag')).toBe('/api/search');
    expect(stripUrlQueryAndHash('GET /api/search?q=secret#frag')).toBe('GET /api/search');
  });

  it('scrubs user and request PII from events', () => {
    const event = scrubEvent({
      type: undefined,
      user: { id: '123', email: 'a@b.com', ip_address: '1.2.3.4' },
      request: {
        url: 'https://christran.io/contact?email=a@b.com#form',
        headers: { cookie: 'sid=secret', authorization: 'Bearer xyz' },
        cookies: { sid: 'secret' },
        data: { message: 'private' },
        query_string: 'email=a@b.com',
        env: { SECRET: 'value' },
        method: 'POST',
      },
    });

    expect(event.user).toBeUndefined();
    expect(event.request?.url).toBe('https://christran.io/contact');
    expect(event.request?.headers).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.data).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
    expect(event.request?.env).toBeUndefined();
    expect(event.request?.method).toBe('POST');
  });

  it('scrubs breadcrumb data from events', () => {
    const event = scrubEvent({
      type: undefined,
      breadcrumbs: [
        {
          category: 'fetch',
          data: {
            url: 'https://christran.io/api?key=123#hash',
            headers: { authorization: 'Bearer xyz' },
            cookies: 'a=b',
            body: 'secret',
            status_code: 200,
          },
        },
      ],
    });

    expect(event.breadcrumbs?.[0]?.data).toEqual({
      url: 'https://christran.io/api',
      status_code: 200,
    });
  });

  it('scrubs extra, contexts, and tags from events', () => {
    const event = scrubEvent({
      type: undefined,
      extra: { secret: 'should-be-removed' },
      contexts: {
        auth: { token: 'drop-whole-context' },
        app: {
          name: 'christran.io',
          url: 'https://christran.io/posts?token=abc#top',
          headers: { cookie: 'sid=1' },
        },
      },
      tags: {
        route: 'blog',
        authorization: 'Bearer xyz',
        url: 'https://christran.io/contact?email=a@b.com#form',
      },
    });

    expect(event.extra).toBeUndefined();
    expect(event.contexts).toEqual({
      app: {
        name: 'christran.io',
        url: 'https://christran.io/posts',
      },
    });
    expect(event.tags).toEqual({
      route: 'blog',
      url: 'https://christran.io/contact',
    });
  });

  it('scrubs breadcrumbs directly', () => {
    const crumb = scrubBreadcrumb({
      category: 'navigation',
      data: {
        from: 'https://christran.io/?ref=x#top',
        to: '/about?utm=1#bio',
        query_string: 'utm=1',
      },
    });
    expect(crumb.data).toEqual({
      from: 'https://christran.io/',
      to: '/about',
    });
  });

  it('scrubs sensitive attributes and query strings from spans', () => {
    const span = scrubSpan({
      trace_id: 't1',
      span_id: 's1',
      name: 'GET /posts?token=abc#top',
      start_timestamp: 1,
      status: 'ok',
      is_segment: true,
      attributes: {
        'url.full': 'https://christran.io/posts?token=abc#top',
        'url.query': 'token=abc',
        'http.request.header.cookie': 'sid=1',
        'http.request.body': '{"secret":1}',
        'user.email': 'a@b.com',
        'http.response.status_code': 200,
      },
    });
    expect(span.name).toBe('GET /posts');
    expect(span.attributes).toEqual({
      'url.full': 'https://christran.io/posts',
      'http.response.status_code': 200,
    });
  });

  it('drops vulnerability-scanner probe paths in server tracesSampler', () => {
    const prodSampler = createServerTracesSampler('production');
    const devSampler = createServerTracesSampler('development');

    for (const probe of [
      '/.env',
      '/.env.local',
      '/.git/config',
      '/wp-admin',
      '/wp-admin/setup-config.php',
      '/wp-login.php',
      '/xmlrpc.php',
      '/config.json',
      '/appsettings.json',
      '/shell.php',
      '/admin.asp',
      '/login.aspx',
    ]) {
      expect(isScannerProbePath(probe), probe).toBe(true);
      expect(prodSampler({ attributes: { 'url.path': probe } }), probe).toBe(0);
      expect(devSampler({ name: `GET ${probe}` }), probe).toBe(0);
    }

    expect(isScannerProbePath('/blog')).toBe(false);
    expect(prodSampler({ attributes: { 'url.path': '/api/homelab/heartbeat' } })).toBe(0.1);
    expect(devSampler({ normalizedRequest: { url: 'https://christran.io/posts' } })).toBe(1.0);
  });

  it('prefers env SENTRY_RELEASE over build release and CF version metadata', () => {
    expect(resolveSentryRelease('env-sha', 'build-sha', 'cf-uuid')).toBe('env-sha');
    expect(resolveSentryRelease(undefined, 'build-sha', 'cf-uuid')).toBe('build-sha');
    expect(resolveSentryRelease('', '', 'cf-uuid')).toBe('cf-uuid');
    expect(resolveSentryRelease(undefined, undefined, undefined)).toBeUndefined();
  });
});
