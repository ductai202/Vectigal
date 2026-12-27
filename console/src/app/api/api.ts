import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components, paths } from './schema';

/** The names of the published contract, so a changed API breaks the build. */
export type Schema = components['schemas'];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type With<M extends Method> = { [P in keyof paths]: paths[P][M] extends object ? P : never }[keyof paths];
type Json<T> = T extends { content: { 'application/json': infer B } } ? B : never;
type Answer<P extends keyof paths, M extends Method> = paths[P][M] extends { responses: infer R }
  ? { [S in keyof R]: S extends 200 | 201 ? Json<R[S]> : never }[keyof R]
  : never;
type Body<P extends keyof paths, M extends Method> = paths[P][M] extends { requestBody: infer B } ? Json<B> : undefined;
type Names<P> = P extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never;

interface Options<P> {
  path: Record<Names<P>, string>;
  query?: Record<string, string | null | undefined>;
  ifMatch?: string;
}

export interface Versioned<T> {
  body: T;
  etag: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly fields: Record<string, string[]>,
    detail: string,
  ) {
    super(detail);
  }
}

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  /** Set by any answer that says so. The screen stays, and the person signs in again next to it. */
  readonly signedOut = signal(false);

  async get<P extends With<'get'>>(path: P, options: Options<P>): Promise<Answer<P, 'get'>> {
    return (await this.send(path, 'get', undefined, options)).body;
  }

  /** Also gives the version of the answer, which a change has to name. */
  read<P extends With<'get'>>(path: P, options: Options<P>): Promise<Versioned<Answer<P, 'get'>>> {
    return this.send(path, 'get', undefined, options);
  }

  async post<P extends With<'post'>>(path: P, body: Body<P, 'post'>, options: Options<P>): Promise<Answer<P, 'post'>> {
    return (await this.send(path, 'post', body, options)).body;
  }

  async patch<P extends With<'patch'>>(path: P, body: Body<P, 'patch'>, options: Options<P>) {
    return (await this.send(path, 'patch', body, options)).body;
  }

  /** Gives the new version too, so the same form can be saved again. */
  put<P extends With<'put'>>(path: P, body: Body<P, 'put'>, options: Options<P>): Promise<Versioned<Answer<P, 'put'>>> {
    return this.send(path, 'put', body, options);
  }

  async delete<P extends With<'delete'>>(path: P, options: Options<P>): Promise<void> {
    await this.send(path, 'delete', undefined, options);
  }

  async signOut() {
    await firstValueFrom(this.http.post('/signout', null, { headers: HEADER }));
  }

  /** Never repeats a request by itself: a lost answer does not mean that nothing happened. */
  private async send<P extends keyof paths, M extends Method>(
    path: P,
    method: M,
    body: Body<P, M> | undefined,
    options: Options<P>,
  ): Promise<Versioned<Answer<P, M>>> {
    const url = path.replace(/{(\w+)}/g, (_, name: string) =>
      encodeURIComponent((options.path as Record<string, string>)[name]),
    );
    const params = Object.fromEntries(
      Object.entries(options.query ?? {}).filter((q): q is [string, string] => q[1] != null),
    );
    const headers = options.ifMatch ? { ...HEADER, 'If-Match': options.ifMatch } : HEADER;
    try {
      const reply = await firstValueFrom(
        this.http.request<Answer<P, M>>(method, url, { body, params, headers, observe: 'response' }),
      );
      return { body: reply.body as Answer<P, M>, etag: reply.headers.get('ETag') };
    } catch (error) {
      if (!(error instanceof HttpErrorResponse)) {
        throw error;
      }
      if (error.status === 401) {
        this.signedOut.set(true);
      }
      const problem = (error.error ?? {}) as { errors?: Record<string, string[]>; detail?: string };
      throw new ApiError(error.status, problem.errors ?? {}, problem.detail ?? '');
    }
  }
}

/** A foreign page can make the browser send the cookie, but not this header. Without it the server ignores the cookie. */
const HEADER: Record<string, string> = { 'X-Tollgate-Console': '1' };
