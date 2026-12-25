// The TensorPass app played for the tests of the local connection: the app's side of each port, as
// LOCAL_CONNECTION.md of the app describes it, the browser's storage, address and loopback permission, and the
// pages of a tab that hands the session over and of another tab of the site that takes a landing. The app checks
// the page's proof of the origin and opens its landing for a binding it does not keep; the plays of the transition
// are the app 0.2.2, of protocol 1, and the app 0.2.4, of protocol 2 with no origin proof.

import assert from 'node:assert/strict';
import {
  createPageKeys, deriveConnectionKeys, fromBase64url, openFrame, originProof, randomBytes, sealFrame, signHello,
  toBase64url,
} from './frameCipher.ts';
import type { ConnectionKeys } from './frameCipher.ts';
import type { PageAddress } from './landing.ts';
import type { PermissionQuery } from './localAccess.ts';
import { LOCAL_PORTS } from './localPorts.ts';
import { LocalConnection } from './localConnection.ts';
import type { LocalEnvironment } from './localConnection.ts';
import type { ReadyFrame } from './originBinding.ts';

export const PAGE = 'https://shop.example/books?q=sea&lang=fr#top';
export const INTENT = /^intent:\/\/tensorpass\.app\/open\?url=([^&]+)&session=([\w-]+)&key=([\w-]+)&binding=([\w-]+)#Intent;scheme=https;package=app\.tensorpass\.aiwallet;end$/;
export const BINDING_KEY = 'tensorpass.localConnection.binding';

// `greet` is the app, which checks the page's proof of the origin. `protocol1` is the app of protocol 1, the
// TensorPass app 0.2.2, whose hello proves nothing and which answers the page's probe. `noOrigin` is the app 0.2.4,
// which speaks protocol 2 with no origin proof and closes a socket whose ready frame is anything but
// `{ ready: true }`. `squat` is another app holding the port that greets with a key of its own, `squat1` one that
// does so in protocol 1, `bare` one that greets in protocol 2 with no proof, `relay` one that passes on the hello
// the app makes on the next port, `replay` one that sends a hello the app made for another socket, and `stall` one
// that takes the connection and never answers it.
type PortPlay =
  'refuse' | 'greet' | 'protocol1' | 'noOrigin' | 'squat' | 'squat1' | 'bare' | 'relay' | 'replay' | 'stall';

// The plays where the app itself answers on the socket.
const APP_PLAYS: readonly PortPlay[] = ['greet', 'protocol1', 'noOrigin'];

// A socket the test plays the app's side of: it opens, greets or refuses, and records what the page sends.
export class PlayedSocket extends EventTarget {
  readonly url: string;
  readonly play: PortPlay;
  readonly sent: string[] = [];
  closed = false;
  private readonly waiters: (() => void)[] = [];

  constructor(url: string, play: PortPlay) {
    super();
    this.url = url;
    this.play = play;
  }

  send(text: string): void {
    this.sent.push(text);
    this.waiters.splice(0).forEach((wake) => wake());
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.dispatchEvent(new Event('close'));
    }
  }

  deliver(data: string): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  sentCount(count: number): Promise<void> {
    return this.sent.length >= count ? Promise.resolve() : new Promise((wake) => this.waiters.push(wake))
      .then(() => this.sentCount(count));
  }
}

// The app's side: its key pair, the session it read from the intent address, its sockets by port, and, as
// LOCAL_CONNECTION.md says, the origin bindings it keeps by id and the landing it opened in the browser, the site's
// home page with its one time code, for a hand over that named no binding it keeps.
export class PlayedApp {
  readonly sockets: PlayedSocket[] = [];
  readonly bindings = new Map<string, Uint8Array<ArrayBuffer>>();
  // The ready frame of each socket the page proved itself on, as the app opened it.
  readonly readyFrames: ReadyFrame[] = [];
  plays: Partial<Record<number, PortPlay>> = { [LOCAL_PORTS[0]]: 'greet' };
  landing: string | null = null;
  // Whether the app of protocol 2 declares the liveness events in its ready frame.
  liveness = false;
  private code: Uint8Array<ArrayBuffer> | null = null;
  private session = new Uint8Array(0);
  private keys = createPageKeys();
  private connectionKeys: Promise<ConnectionKeys> | null = null;
  private sentSeq = 0;
  private readSeq = 0;
  private readonly socketWaiters: (() => void)[] = [];

  handedOver(address: string): void {
    const [, url, session, pageKey, binding] = INTENT.exec(address) ?? [];
    this.session = fromBase64url(session);
    this.connectionKeys = this.keys.then(({ keys }) => deriveConnectionKeys(
      keys.privateKey, fromBase64url(pageKey), fromBase64url(session),
    ));
    this.code = binding && this.bindings.has(binding) ? null : randomBytes(32);
    this.landing = this.code
      ? `${new URL(decodeURIComponent(url)).origin}/#tensorpass-bind=${session}.${toBase64url(this.code)}` : null;
  }

  openSocket = (url: string): WebSocket => {
    const socket = new PlayedSocket(url, this.plays[Number(new URL(url).port)] ?? 'refuse');
    this.sockets.push(socket);
    this.socketWaiters.splice(0).forEach((wake) => wake());
    setImmediate(() => void this.play(socket));
    return socket as unknown as WebSocket;
  };

  /** The last socket the app answered on, else the last socket the page opened. */
  get socket(): PlayedSocket {
    return this.sockets.findLast((socket) => APP_PLAYS.includes(socket.play)) ?? this.sockets[this.sockets.length - 1];
  }

  socketCount(count: number): Promise<void> {
    return this.sockets.length >= count ? Promise.resolve()
      : new Promise<void>((wake) => this.socketWaiters.push(wake)).then(() => this.socketCount(count));
  }

  /** The message of the page's next frame, checked to follow the last one. */
  async read(): Promise<unknown> {
    await this.socket.sentCount(this.readSeq + 1);
    const frame = await openFrame((await this.connectionKeys!).frame, this.socket.sent[this.readSeq]);
    assert.equal(frame.seq, ++this.readSeq);
    return frame.message;
  }

  async reply(message: unknown, seq = ++this.sentSeq): Promise<void> {
    this.socket.deliver(await sealFrame((await this.connectionKeys!).frame, { seq, message }));
  }

  private async play(socket: PlayedSocket): Promise<void> {
    const { play } = socket;
    if (play === 'refuse') {
      socket.dispatchEvent(new Event('error'));
      socket.close();
      return;
    }
    if (play === 'stall') {
      return;
    }
    socket.dispatchEvent(new Event('open'));
    socket.deliver(JSON.stringify(await this.helloOf(socket.url, play)));
    if (APP_PLAYS.includes(play)) {
      this.sentSeq = 0;
      this.readSeq = 0;
    }
    if (play === 'greet' || play === 'noOrigin') {
      await this.confirm(socket, await this.read() as ReadyFrame);
    }
    if (play === 'protocol1') {
      const { request } = await this.read() as { request: { id: string; method: string } };
      assert.equal(request.method, 'status');
      await this.reply({ event: { id: request.id, kind: 'result', result: { connected: true } } });
    }
  }

  // Answers the page's ready frame with the app's own, or closes the socket: the app 0.2.4 takes `{ ready: true }`
  // alone, and the app takes a frame that proves the origin.
  private async confirm(socket: PlayedSocket, ready: ReadyFrame): Promise<void> {
    this.readyFrames.push(ready);
    const taken = socket.play === 'noOrigin'
      ? JSON.stringify(ready) === JSON.stringify({ ready: true }) : await this.originProven(ready);
    if (taken) {
      await this.reply(this.liveness ? { ready: true, liveness: 1 } : { ready: true });
    } else {
      socket.close();
    }
  }

  // Whether the page's ready frame proves the landing's code, whose binding the app then keeps, or a binding the
  // app keeps, for this session and the app's key.
  private async originProven(ready: ReadyFrame): Promise<boolean> {
    const appPoint = (await this.keys).keys.publicKey;
    if (ready.ready !== true || typeof ready.binding !== 'string' || typeof ready.proof !== 'string') {
      return false;
    }
    const key = this.code ?? this.bindings.get(ready.binding);
    if (!key || ready.proof !== await originProof(key, this.session, appPoint)) {
      return false;
    }
    if (this.code && typeof ready.secret === 'string') {
      this.bindings.set(ready.binding, fromBase64url(ready.secret));
      this.code = null;
    }
    return true;
  }

  private async helloOf(url: string, play: PortPlay): Promise<object> {
    const { searchParams, port } = new URL(url);
    const challenge = fromBase64url(searchParams.get('challenge') ?? '');
    const key = toBase64url((await this.keys).keys.publicKey);
    const { hello } = await this.connectionKeys!;
    switch (play) {
      case 'protocol1':
        return { type: 'hello', key, version: 1 };
      case 'noOrigin':
        return { type: 'hello', key, version: 2, proof: await signHello(hello, challenge, Number(port)) };
      case 'squat':
        return { type: 'hello', key: toBase64url((await createPageKeys()).keys.publicKey), version: 2,
          proof: toBase64url(randomBytes(32)) };
      case 'squat1':
        return { type: 'hello', key: toBase64url((await createPageKeys()).keys.publicKey), version: 1 };
      case 'bare':
        return { type: 'hello', key, version: 2 };
      case 'relay':
        return { type: 'hello', key, version: 2, proof: await signHello(hello, challenge, Number(port) + 1) };
      case 'replay':
        return { type: 'hello', key, version: 2, proof: await signHello(hello, randomBytes(16), Number(port)) };
      default:
        return {
          type: 'hello', key, version: 2, proof: await signHello(hello, challenge, Number(port)), originProof: 1,
        };
    }
  }
}

// The Permissions API of a browser whose answer for the loopback the test sets and changes.
export function playedPermission(state: string) {
  const status = Object.assign(new EventTarget(), { state });
  const permissions: PermissionQuery = { query: async () => status };
  const change = (next: string) => {
    status.state = next;
    status.dispatchEvent(new Event('change'));
  };
  return { permissions, change };
}

export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

// The page's address, whose landing fragment the page drops and whose return navigation the test records.
// `later` holds the tasks the page runs again while a router may write the address back, which a test runs with
// `runLater`.
export interface PlayedAddress extends PageAddress {
  href: string;
  navigated: string[];
  navigate(address: string): void;
  later: (() => void)[];
  runLater(): void;
}

export function playedAddress(href: string): PlayedAddress {
  return {
    href,
    navigated: [],
    later: [],
    replace(address) {
      this.href = address;
    },
    navigate(address) {
      this.navigated.push(address);
      this.href = address;
    },
    again(task) {
      this.later.push(task);
    },
    runLater() {
      for (const task of this.later) {
        task();
      }
    },
  };
}

// A site whose page bound its origin with the app before, as most tests start from.
export function boundSite(app: PlayedApp): Storage {
  const siteStorage = memoryStorage();
  const [id, secret] = [randomBytes(16), randomBytes(32)];
  app.bindings.set(toBase64url(id), secret);
  siteStorage.setItem(BINDING_KEY, JSON.stringify({ id: toBase64url(id), secret: toBase64url(secret) }));
  return siteStorage;
}

export interface Setup {
  now?: () => number;
  permissions?: PermissionQuery;
  bound?: boolean;
}

export function setup({ now = () => 1_000, permissions, bound = true }: Setup = {}) {
  const app = new PlayedApp();
  const storage = memoryStorage();
  const siteStorage = bound ? boundSite(app) : memoryStorage();
  const env: LocalEnvironment = {
    storage, siteStorage, address: playedAddress(PAGE), openSocket: app.openSocket, now, permissions,
  };
  return { app, storage, siteStorage, env, connection: new LocalConnection(env) };
}

export async function handedOver(options: Setup = {}) {
  const context = setup(options);
  context.app.handedOver(await context.connection.handOver(PAGE));
  return context;
}

// A page of the site in another tab of the same browser, at `address`, which watches the page as the client does.
export function anotherTab(env: LocalEnvironment, address: string) {
  const tab = { ...env, storage: memoryStorage(), address: playedAddress(address) };
  const connection = new LocalConnection(tab);
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  });
  connection.watch(page as unknown as Window);
  return { connection, tab };
}

// Whether a promise settled once the work queued so far ran.
export async function settledYet(answer: Promise<unknown>): Promise<boolean> {
  let settled = false;
  answer.then(() => undefined, () => undefined).finally(() => {
    settled = true;
  });
  await new Promise(setImmediate);
  return settled;
}
