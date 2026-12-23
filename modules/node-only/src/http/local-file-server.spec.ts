import fs from 'fs';
import os from 'os';
import path from 'path';
import { IncomingMessage, ServerResponse } from 'http';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock, MockProxy } from 'vitest-mock-extended';
import { LocalFileServer } from './local-file-server.js';

describe('LocalFileServer', () => {
  let temporaryRoot: string;
  let fileRoot: string;
  let server: LocalFileServer;

  beforeEach(() => {
    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ratchet-local-file-server-'));
    fileRoot = path.join(temporaryRoot, 'files');
    fs.mkdirSync(fileRoot);
    server = new LocalFileServer(0, false, fileRoot);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    const cleanupRoot: string = path.resolve(temporaryRoot);
    if (path.dirname(cleanupRoot) !== path.resolve(os.tmpdir()) || !path.basename(cleanupRoot).startsWith('ratchet-local-file-server-')) {
      throw new Error('Unexpected temporary directory');
    }
    fs.rmSync(cleanupRoot, { recursive: true, force: true });
  });

  async function request(url: string | undefined, target: LocalFileServer = server): Promise<MockProxy<ServerResponse>> {
    const response = mock<ServerResponse>();
    await target.requestHandler(mock<IncomingMessage>({ url }), response);
    return response;
  }

  function body(response: MockProxy<ServerResponse>): string {
    return String(response.end.mock.calls[0][0]);
  }

  test.each(['/%', '/%ZZ', '/%E0%A4%A', '/%FF', '/%00', 'http://['])('returns 400 for malformed path %s', async (url) => {
    const response = await request(url);
    expect(response.statusCode).toBe(400);
    expect(body(response)).toBe('Bad path');
  });

  test('defaults a missing URL to the root directory', async () => {
    const response = await request(undefined);
    expect(response.statusCode).toBe(200);
    expect(body(response)).toContain('<h1>Files in ');
    expect(body(response)).not.toContain('>..</a>');
  });

  test.each(['report #1 & 100% café.txt', 'a+b.txt', '%2e%2e.txt', '..notes.txt', 'page.html', 'unknown.unrecognized-extension'])(
    'serves %s without changing its name or contents',
    async (file) => {
      const contents: string = '<html><script>console.log("local app");</script></html>';
      fs.writeFileSync(path.join(fileRoot, file), contents);
      const response = await request('/' + encodeURIComponent(file) + '?cache=1');
      expect(response.statusCode).toBe(200);
      expect(body(response)).toBe(contents);
      if (file === 'unknown.unrecognized-extension') {
        expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
      }
    },
  );

  test.each(['', '/'])('preserves encoded directory navigation with trailing slash "%s"', async (trailingSlash) => {
    const parent: string = 'folder & café';
    const file: string = '100% # café.txt';
    fs.mkdirSync(path.join(fileRoot, parent, 'child'), { recursive: true });
    fs.writeFileSync(path.join(fileRoot, parent, 'child', file), 'file contents');
    const directoryUrl: string = '/' + encodeURIComponent(parent) + '/child';
    const response = await request(directoryUrl + trailingSlash);
    expect(response.statusCode).toBe(200);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'text/html; charset=utf-8');
    expect(body(response)).toContain('<a href="/' + encodeURIComponent(parent) + '">..</a>');
    expect(body(response)).toContain('folder &amp; café');

    const fileUrl: string = directoryUrl + '/' + encodeURIComponent(file);
    expect(body(response)).toContain('<a href="' + fileUrl + '">' + file + '</a>');
    const fileResponse = await request(fileUrl);
    expect(fileResponse.statusCode).toBe(200);
    expect(body(fileResponse)).toBe('file contents');
  });

  test('escapes directory headings, filenames, and link attributes', () => {
    const file: string = '<img src=x onerror="alert(1)"> & \' #%.txt';
    vi.spyOn(fs, 'readdirSync').mockReturnValueOnce([file] as unknown as ReturnType<typeof fs.readdirSync>);
    const response = mock<ServerResponse>();
    server.writeFolderListToResponse('/a%22%20%26%20b%27/', '<root> & "\'', response);
    expect(body(response)).toContain('Files in &lt;root&gt; &amp; &quot;&#39;');
    expect(body(response)).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39; #%.txt');
    expect(body(response)).toContain(
      'href="/a%22%20%26%20b&#39;/%3Cimg%20src%3Dx%20onerror%3D%22alert(1)%22%3E%20%26%20&#39;%20%23%25.txt"',
    );
    expect(body(response)).not.toContain('<img');
  });

  test('uses the normalized URL path for directory links', async () => {
    const response = await request('//untrusted.example/?ignored=1');
    expect(response.statusCode).toBe(200);
    expect(body(response)).not.toContain('untrusted.example');
    expect(body(response)).not.toContain('>..</a>');
  });

  test('returns 404 for missing files and non-directory path components', async () => {
    fs.writeFileSync(path.join(fileRoot, 'file.txt'), 'contents');
    for (const url of ['/missing.txt', '/file.txt/child']) {
      const response = await request(url);
      expect(response.statusCode).toBe(404);
      expect(body(response)).toContain('No such file: ');
    }
  });

  test('escapes request paths in missing-file responses', async () => {
    vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('Missing file'), { code: 'ENOENT' });
    });
    vi.spyOn(fs, 'realpathSync').mockReturnValue(fileRoot);
    const response = await request('/%3Cscript%3E%26%22%27');
    expect(response.statusCode).toBe(404);
    expect(body(response)).toContain('/&lt;script&gt;&amp;&quot;&#39;');
    expect(body(response)).not.toContain('<script>');
  });

  test.each([
    ['ENOENT', 404],
    ['ENOTDIR', 404],
    ['EACCES', 403],
    ['EPERM', 403],
    ['EIO', 500],
  ])('handles filesystem error %s with status %s', async (code, status) => {
    vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('Private filesystem details'), { code });
    });
    const response = await request('/');
    expect(response.statusCode).toBe(status);
    expect(body(response)).not.toContain('Private filesystem details');
  });

  test('handles failures while reading file contents', async () => {
    fs.writeFileSync(path.join(fileRoot, 'file.txt'), 'contents');
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw new Error('Private read failure');
    });
    const response = await request('/file.txt');
    expect(response.statusCode).toBe(500);
    expect(body(response)).toBe('Internal server error');
  });

  test('rejects encoded traversal and symlinks to sibling directories', async () => {
    const sibling: string = path.join(temporaryRoot, 'files-sibling');
    fs.mkdirSync(sibling);
    fs.writeFileSync(path.join(sibling, 'secret.txt'), 'secret contents');
    fs.symlinkSync(sibling, path.join(fileRoot, 'external-link'), 'junction');
    for (const url of ['/..%2Ffiles-sibling%2Fsecret.txt', '/external-link/secret.txt']) {
      const response = await request(url);
      expect(response.statusCode).toBe(403);
      expect(body(response)).toBe('Forbidden');
    }
  });

  test('allows symlinks to files inside the root', async () => {
    const internal: string = path.join(fileRoot, 'internal');
    fs.mkdirSync(internal);
    fs.writeFileSync(path.join(internal, 'file.txt'), 'internal contents');
    fs.symlinkSync(internal, path.join(fileRoot, 'internal-link'), 'junction');
    const response = await request('/internal-link/file.txt');
    expect(response.statusCode).toBe(200);
    expect(body(response)).toBe('internal contents');
  });

  test('supports using a filesystem root as the served directory', async () => {
    const volumeRoot: string = path.parse(fileRoot).root;
    const rootServer = new LocalFileServer(0, false, volumeRoot);
    const fixture: string = path.join(fileRoot, 'fixture.txt');
    fs.writeFileSync(fixture, 'root fixture');
    const stats: fs.Stats = fs.statSync(fixture);
    vi.spyOn(fs, 'realpathSync').mockImplementation((value) => path.resolve(String(value)));
    vi.spyOn(fs, 'statSync').mockReturnValue(stats);
    vi.spyOn(fs, 'readFileSync').mockReturnValue(Buffer.from('root fixture'));
    const response = await request('/fixture.txt', rootServer);
    expect(response.statusCode).toBe(200);
    expect(body(response)).toBe('root fixture');
  });
});
