import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { AuditPage } from './pages/audit';
import { LimitsPage } from './pages/limits';
import { MembersPage } from './pages/members';
import { ProjectPage } from './pages/project';
import { ProjectsPage } from './pages/projects';
import { RequestPage } from './pages/request';
import { DraftPage, VersionsPage } from './pages/routing';
import { TenantsPage } from './pages/tenants';
import { UsagePage } from './pages/usage';

// The server gives the page only for addresses it knows: "/", "/tenants/...", "/routing/...", and "/audit".
export const routes: Routes = [
  { path: 'tenants', component: TenantsPage },
  { path: 'tenants/:tenant/projects', component: ProjectsPage },
  {
    path: 'tenants/:tenant/projects/:project',
    component: ProjectPage,
    canDeactivate: [(page: ProjectPage) => page.mayLeave()],
  },
  {
    path: 'tenants/:tenant/projects/:project/prompts',
    loadComponent: () => import('./pages/prompts').then((m) => m.PromptsPage),
  },
  {
    path: 'tenants/:tenant/projects/:project/prompts/:prompt',
    loadComponent: () => import('./pages/prompt').then((m) => m.PromptPage),
  },
  {
    path: 'tenants/:tenant/projects/:project/prompts/:prompt/versions/new',
    loadComponent: () => import('./pages/prompt-version').then((m) => m.PromptVersionPage),
  },
  {
    path: 'tenants/:tenant/projects/:project/prompts/:prompt/compare',
    loadComponent: () => import('./pages/prompt-compare').then((m) => m.PromptComparePage),
  },
  {
    path: 'tenants/:tenant/projects/:project/evaluations',
    loadComponent: () => import('./pages/evaluations').then((m) => m.EvaluationsPage),
  },
  {
    path: 'tenants/:tenant/projects/:project/evaluations/:evaluation',
    loadComponent: () => import('./pages/evaluation').then((m) => m.EvaluationPage),
  },
  {
    path: 'tenants/:tenant/projects/:project/evaluations/:evaluation/compare/:other',
    loadComponent: () => import('./pages/evaluation-compare').then((m) => m.EvaluationComparePage),
  },
  { path: 'tenants/:tenant/projects/:project/limits', component: LimitsPage },
  { path: 'tenants/:tenant/projects/:project/keys/:key/limits', component: LimitsPage },
  { path: 'tenants/:tenant/limits', component: LimitsPage },
  { path: 'tenants/:tenant/usage', component: UsagePage },
  { path: 'tenants/:tenant/members', component: MembersPage },
  { path: 'tenants/:tenant/requests', component: RequestPage },
  { path: 'tenants/:tenant/requests/:id', component: RequestPage },
  { path: 'tenants/:tenant/audit', component: AuditPage },
  {
    path: 'providers',
    loadComponent: () => import('./pages/providers').then((m) => m.ProvidersPage),
  },
  {
    path: 'providers/:id',
    loadComponent: () => import('./pages/provider-detail').then((m) => m.ProviderDetailPage),
  },
  { path: 'routing/draft', component: DraftPage, canDeactivate: [(page: DraftPage) => page.mayLeave()] },
  { path: 'routing/versions', component: VersionsPage },
  { path: 'audit', component: AuditPage },
  { path: 'tenants/:tenant', redirectTo: 'tenants/:tenant/projects' },
  { path: '', pathMatch: 'full', children: [] }, // App opens the right screen when it knows the person
  { path: '**', redirectTo: () => inject(Router).createUrlTree(['/']) },
];
