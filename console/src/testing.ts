import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { routes } from './app/app.routes';

export const TENANT = {
  id: 'ten_1',
  name: 'Acme Health',
  status: 'active',
  allowed_regions: ['eu'],
  allowed_retention: ['zero'],
  allowed_aliases: ['chat-default', 'chat-fast'],
  created_at: '2026-12-01T00:00:00Z',
};

export function me(role: 'tenant_viewer' | 'tenant_admin' | null, platform = false) {
  return {
    name: 'Lan Nguyen',
    issuer: 'https://idp.test',
    subject: 'lan',
    platform_administrator: platform,
    tenants: role ? [{ id: TENANT.id, name: TENANT.name, status: 'active', role }] : [],
  };
}

/** A component with a server that answers what the test says. */
export class Screen<T> {
  private constructor(
    readonly fixture: ComponentFixture<T>,
    readonly server: HttpTestingController,
  ) {}

  static async open<T>(component: Type<T>, inputs: Record<string, unknown> = {}): Promise<Screen<T>> {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter(routes, withComponentInputBinding())],
    });
    const fixture = TestBed.createComponent(component);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    return new Screen(fixture, TestBed.inject(HttpTestingController));
  }

  /** Answers the one open request whose address ends with this text. */
  async answer(url: string, body: object | null, status = 200, headers: Record<string, string> = {}) {
    await this.settle();
    const request = this.server.expectOne((r) => r.urlWithParams.endsWith(url));
    request.flush(body, { status, statusText: String(status), headers });
    await this.settle();
    return request.request;
  }

  async lose(url: string) {
    await this.settle();
    this.server.expectOne((r) => r.urlWithParams.endsWith(url)).error(new ProgressEvent('error'));
    await this.settle();
  }

  async settle() {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      this.fixture.detectChanges();
    }
  }

  get text(): string {
    return (this.fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
  }

  button(name: string): HTMLButtonElement | undefined {
    const all = (this.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button, a');
    return [...all].find((b) => b.textContent!.trim() === name);
  }

  async press(name: string) {
    const button = this.button(name);
    expect(button, `There is no button "${name}" in: ${this.text}`).toBeDefined();
    button!.click();
    await this.settle();
  }

  field(label: string): HTMLInputElement {
    const all = (this.fixture.nativeElement as HTMLElement).querySelectorAll('label');
    const found = [...all].find((l) => l.textContent!.trim().startsWith(label));
    expect(found, `There is no field "${label}"`).toBeDefined();
    return (found!.control ?? document.getElementById(found!.htmlFor)) as HTMLInputElement;
  }

  async type(label: string, value: string) {
    const input = this.field(label);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await this.settle();
  }
}
