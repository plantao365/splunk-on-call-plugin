import { definePluginWeb, type PluginNavItem } from '@plantao365/web-sdk';
import { ReminderForm } from './ReminderForm';
import { RunDetailPage } from './RunDetailPage';
import { SentRemindersPage } from './SentRemindersPage';
import { SplunkPage } from './SplunkPage';
import { Navigate } from 'react-router';
import { PERMISSION, tabPath } from './types';
import './styles.css';

/** Rotas antigas (links de e-mail e favoritos): cada uma vira a aba ou etapa equivalente. */
const redirectTo = (to: string) => () => <Navigate to={to} replace />;

export default definePluginWeb({
  routes: [
    { path: '', component: SplunkPage, permission: PERMISSION.viewHistory },
    { path: 'reminders/new', component: ReminderForm, permission: PERMISSION.manageConfig },
    { path: 'reminders/sent', component: SentRemindersPage, permission: PERMISSION.viewHistory },
    { path: 'reminders/:key', component: ReminderForm, permission: PERMISSION.manageConfig },
    { path: 'history/:id', component: RunDetailPage, permission: PERMISSION.viewHistory },
    { path: 'config', component: redirectTo(tabPath('config')), permission: PERMISSION.manageConfig },
    { path: 'members', component: redirectTo(tabPath('members')), permission: PERMISSION.manageConfig },
    { path: 'rotation', component: redirectTo(tabPath('config', 'rot')), permission: PERMISSION.manageConfig },
    { path: 'reminders', component: redirectTo(tabPath('reminders')), permission: PERMISSION.manageConfig },
    { path: 'history', component: redirectTo(tabPath('history')), permission: PERMISSION.viewHistory },
  ],
  nav: [
    {
      label: 'Splunk',
      // Seção declarada em `navGroups` no manifesto (kernel 2.1.0): o host a cria ou reaproveita.
      // O web-sdk 1.30.0 ainda tipa `group` como 'schedule' | 'admin'; o cast cai com o SDK novo.
      group: 'integrations' as PluginNavItem['group'],
      permission: PERMISSION.viewHistory,
      // Sinal de rádio, em traço.
      icon: [
        'M4.9 19.1a10 10 0 0 1 0-14.2',
        'M7.8 16.2a6 6 0 0 1 0-8.4',
        'M16.2 7.8a6 6 0 0 1 0 8.4',
        'M19.1 4.9a10 10 0 0 1 0 14.2',
        'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
      ],
    },
  ],
});
