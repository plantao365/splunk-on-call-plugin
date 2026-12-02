import { definePluginWeb } from '@plantao365/web-sdk';
import { ConfigForm } from './ConfigForm';
import { HistoryPage } from './HistoryPage';
import { RunDetailPage } from './RunDetailPage';
import { StatusPage } from './StatusPage';
import { PERMISSION } from './types';
import './styles.css';

export default definePluginWeb({
  routes: [
    { path: '', component: StatusPage, permission: PERMISSION.viewHistory },
    { path: 'config', component: ConfigForm, permission: PERMISSION.manageConfig },
    { path: 'history', component: HistoryPage, permission: PERMISSION.viewHistory },
    { path: 'history/:id', component: RunDetailPage, permission: PERMISSION.viewHistory },
  ],
  nav: [
    {
      label: 'Splunk',
      // O kernel 2.0.0 só tem 'schedule' e 'admin'. O grupo "Integrações" depende de um
      // NavGroup novo no core; até lá o item fica em 'admin'.
      group: 'admin',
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
