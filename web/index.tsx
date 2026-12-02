import { definePluginWeb, type PluginNavItem } from '@plantao365/web-sdk';
import { ConfigForm } from './ConfigForm';
import { HistoryPage } from './HistoryPage';
import { MembersPage } from './MembersPage';
import { ReminderForm } from './ReminderForm';
import { RotationPage } from './RotationPage';
import { RunDetailPage } from './RunDetailPage';
import { StatusPage } from './StatusPage';
import { Navigate } from 'react-router';
import { PERMISSION, REMINDERS_TAB_PATH } from './types';
import './styles.css';

/** Rota antiga dos avisos: agora é a aba Avisos da configuração. */
const RemindersRedirect = () => <Navigate to={REMINDERS_TAB_PATH} replace />;

export default definePluginWeb({
  routes: [
    { path: '', component: StatusPage, permission: PERMISSION.viewHistory },
    { path: 'config', component: ConfigForm, permission: PERMISSION.manageConfig },
    { path: 'members', component: MembersPage, permission: PERMISSION.manageConfig },
    { path: 'rotation', component: RotationPage, permission: PERMISSION.manageConfig },
    { path: 'reminders', component: RemindersRedirect, permission: PERMISSION.manageConfig },
    { path: 'reminders/new', component: ReminderForm, permission: PERMISSION.manageConfig },
    { path: 'reminders/:key', component: ReminderForm, permission: PERMISSION.manageConfig },
    { path: 'history', component: HistoryPage, permission: PERMISSION.viewHistory },
    { path: 'history/:id', component: RunDetailPage, permission: PERMISSION.viewHistory },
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
