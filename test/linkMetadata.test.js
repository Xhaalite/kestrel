import assert from 'node:assert/strict';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fetchLinkPage, isPublicAddress } from '../server/linkMetadata.ts';

test('only globally routable address ranges are accepted', () => {
  for (const address of [
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.2',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '::1',
    '::ffff:8.8.8.8',
    'fc00::1',
    'fe80::1',
    '2001:db8::1',
    '2002::1',
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test('fetches pin validated addresses and reject redirects to private destinations', async (t) => {
  let requests = 0;
  t.mock.method(http, 'get', (_url, options, callback) => {
    requests++;
    options.lookup('example.test', {}, (error, address, family) => {
      assert.equal(error, null);
      assert.equal(address, '8.8.8.8');
      assert.equal(family, 4);
    });
    const request = new PassThrough();
    const response = Object.assign(new PassThrough(), {
      statusCode: 302,
      headers: { location: 'http://127.0.0.2/private' },
    });
    process.nextTick(() => {
      callback(response);
      response.end();
    });
    return request;
  });
  await assert.rejects(fetchLinkPage(new URL('http://8.8.8.8/')), /public address/);
  assert.equal(requests, 1);
});

test('fetches return HTML from an allowed destination and limit response size', async (t) => {
  let html = '<title>Example</title>';
  t.mock.method(http, 'get', (_url, _options, callback) => {
    const request = new PassThrough();
    const response = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    process.nextTick(() => {
      callback(response);
      response.end(html);
    });
    return request;
  });
  assert.equal((await fetchLinkPage(new URL('http://8.8.8.8/'))).html, html);
  html = 'x'.repeat(1024 * 1024 + 1);
  await assert.rejects(fetchLinkPage(new URL('http://8.8.8.8/')), /too large/);
});

test('public redirects are followed with a freshly pinned destination', async (t) => {
  const destinations = [];
  t.mock.method(http, 'get', (url, options, callback) => {
    options.lookup(url.hostname, {}, (_error, address) => destinations.push(address));
    const request = new PassThrough();
    const response = Object.assign(
      new PassThrough(),
      url.hostname === '8.8.8.8'
        ? { statusCode: 302, headers: { location: 'http://1.1.1.1/page' } }
        : { statusCode: 200, headers: { 'content-type': 'text/html' } },
    );
    process.nextTick(() => {
      callback(response);
      response.end('<title>Redirected</title>');
    });
    return request;
  });
  const result = await fetchLinkPage(new URL('http://8.8.8.8/'));
  assert.equal(result.url.href, 'http://1.1.1.1/page');
  assert.deepEqual(destinations, ['8.8.8.8', '1.1.1.1']);
});
