import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { ProjectPage } from './pages/project';
import { ProjectsPage } from './pages/projects';
import { TenantsPage } from './pages/tenants';

// The server gives the page only for addresses it knows: "/", "/tenants/...", and "/routing/...".
export const routes: Routes = [
  { path: 'tenants', component: TenantsPage },
  { path: 'tenants/:tenant/projects', component: ProjectsPage },
  {
    path: 'tenants/:tenant/projects/:project',
    component: ProjectPage,
    canDeactivate: [(page: ProjectPage) => page.mayLeave()],
  },
  { path: 'tenants/:tenant', redirectTo: 'tenants/:tenant/projects' },
  { path: '', pathMatch: 'full', children: [] }, // App opens the right screen when it knows the person
  { path: '**', redirectTo: () => inject(Router).createUrlTree(['/']) },
];
