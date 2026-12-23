import { Logger } from '@bitblit/ratchet-common/logger/logger';
import { LoggerLevelName } from '@bitblit/ratchet-common/logger/logger-level-name';
import http, { IncomingMessage, Server, ServerResponse } from 'http';
import https from 'https';
import { LocalServerCert } from './local-server-cert.js';
import { EsmRatchet } from '@bitblit/ratchet-common/lang/esm-ratchet';
import path from 'path';
import fs from 'fs';
import mime from 'mime-types';
import { SimpleArgRatchet } from '@bitblit/ratchet-common/lang/simple-arg-ratchet';
import { ErrorRatchet } from '@bitblit/ratchet-common/lang/error-ratchet';
import { NumberRatchet } from '@bitblit/ratchet-common/lang/number-ratchet';
import { BooleanRatchet } from '@bitblit/ratchet-common/lang/boolean-ratchet';

/**
 * Very simple file server like 'serve', but can run https for things that
 * need that (like most apis these days)
 */
export class LocalFileServer {
  private server: Server;
  private urlRoot: string;

  constructor(
    private port: number = 8888,
    private https: boolean = false,
    private fileRoot: string = EsmRatchet.fetchDirName(import.meta.url),
  ) {
    if (fs.existsSync(fileRoot)) {
      if (!fs.statSync(fileRoot).isDirectory()) {
        throw ErrorRatchet.fErr('Cannot start with %s - it is not a directory', fileRoot);
      }
    } else {
      throw ErrorRatchet.fErr('Cannot start with %s - it does not exist', fileRoot);
    }
  }

  async runServer(): Promise<boolean> {
    return new Promise<boolean>((res, rej) => {
      try {
        Logger.info('Starting file server on port %d at root %s', this.port, this.fileRoot);

        if (this.https) {
          const options = {
            key: LocalServerCert.CLIENT_KEY_PEM,
            cert: LocalServerCert.CLIENT_CERT_PEM,
          };
          Logger.info(
            'Starting https server - THIS SERVER IS NOT SECURE!  The KEYS are in the code!  Testing Server Only - Use at your own risk!',
          );
          this.server = https.createServer(options, this.requestHandler.bind(this)).listen(this.port);
          this.urlRoot = 'https://localhost:' + this.port;
        } else {
          this.server = http.createServer(this.requestHandler.bind(this)).listen(this.port);
          this.urlRoot = 'http://localhost:' + this.port;
        }
        Logger.info('File server is listening');

        // Also listen for SIGINT
        process.on('SIGINT', () => {
          Logger.info('Caught SIGINT - shutting down test server...');
          this.server.close();
          res(true);
        });
      } catch (err) {
        Logger.error('Local server failed : %s', err, err);
        rej(err);
      }
    });
  }

  async requestHandler(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let pathname: string;
    let decoded: string;
    try {
      pathname = new URL(request.url ?? '/', this.urlRoot ?? 'http://localhost').pathname;
      decoded = decodeURIComponent(pathname);
      if (decoded.includes('\0')) {
        throw new Error('Null byte in path');
      }
    } catch {
      response.statusCode = 400;
      response.end('Bad path');
      return;
    }

    try {
      const rootReal: string = fs.realpathSync(this.fileRoot);
      const candidate: string = path.resolve(rootReal, decoded.replace(/^\/+/, ''));
      if (LocalFileServer.isOutsideRoot(rootReal, candidate)) {
        response.statusCode = 403;
        response.end('Forbidden');
        return;
      }

      const targetReal: string = fs.realpathSync(candidate);
      if (LocalFileServer.isOutsideRoot(rootReal, targetReal)) {
        response.statusCode = 403;
        response.end('Forbidden');
        return;
      }

      const stats: fs.Stats = fs.statSync(targetReal);
      if (stats.isFile()) {
        let mimetype: string = mime.contentType(mime.lookup(targetReal) || 'application/octet-stream') || 'application/octet-stream';
        if (mimetype === 'video/mp2t') {
          // Not very likely for me!
          mimetype = 'text/x-typescript';
        }
        const buf: Buffer = fs.readFileSync(targetReal);
        response.setHeader('Content-Type', mimetype);
        response.statusCode = 200;
        response.end(buf);
      } else if (stats.isDirectory()) {
        this.writeFolderListToResponse(pathname, targetReal, response);
      } else {
        response.statusCode = 404;
        response.end('Not found');
      }
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        response.statusCode = 404;
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<html><body>No such file: ${LocalFileServer.escapeHtml(decoded)}</body></html>`);
      } else if (err.code === 'EACCES' || err.code === 'EPERM') {
        response.statusCode = 403;
        response.end('Forbidden');
      } else {
        Logger.error('Failed to serve local file: %s', err, err);
        response.statusCode = 500;
        response.end('Internal server error');
      }
    }
  }

  public writeFolderListToResponse(rootpth: string, pth: string, response: ServerResponse): void {
    const decoded: string = decodeURIComponent(rootpth);
    const urlPath: string = process.platform === 'win32' ? decoded.replace(/\\/g, '/') : decoded;
    const segments: string[] = path.posix
      .normalize(urlPath)
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment));

    response.statusCode = 200;
    response.setHeader('Content-Type', 'text/html; charset=utf-8');

    let body: string = '<html><body><h1>Files in ' + LocalFileServer.escapeHtml(pth) + '</h1><ul>';

    if (segments.length > 0) {
      const parentUrl: string = '/' + segments.slice(0, -1).join('/');
      body += '<li><a href="' + LocalFileServer.escapeHtml(parentUrl) + '">..</a></li>';
    }

    fs.readdirSync(pth).forEach((file) => {
      const fileUrl: string = '/' + [...segments, encodeURIComponent(file)].join('/');
      body += `<li><a href="${LocalFileServer.escapeHtml(fileUrl)}">${LocalFileServer.escapeHtml(file)}</a></li>`;
    });

    body += '</ul></body></html>';

    response.end(body);
  }

  private static isOutsideRoot(root: string, target: string): boolean {
    const relative: string = path.relative(root, target);
    return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
  }

  private static escapeHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  public static async runLocalFileServerFromCliArgs(args: string[]): Promise<void> {
    Logger.setLevel(LoggerLevelName.debug);
    const pArgs: Record<string, string> = SimpleArgRatchet.parseSingleArgs(args, ['root', 'port', 'https']);
    const port: number = pArgs['port'] ? NumberRatchet.safeNumber(pArgs['port']) : 8888;
    const https: boolean = pArgs['https'] ? BooleanRatchet.parseBool(pArgs['https']) : false;
    const root: string = pArgs['root'] ?? EsmRatchet.fetchDirName(import.meta.url);
    const testServer: LocalFileServer = new LocalFileServer(port, https, root);
    const res: boolean = await testServer.runServer();
    Logger.info('Res was : %s', res);
  }
}
