import { useSearchParams } from 'react-router';
import { EmptyState, PluginPage, usePermissions } from '@plantao365/web-sdk';
import { ConfigForm } from './ConfigForm';
import { HistoryPage } from './HistoryPage';
import { MembersPage } from './MembersPage';
import { RemindersTab } from './RemindersTab';
import { StatusPage } from './StatusPage';
import { Tabs } from './Tabs';
import { PERMISSION, type TabId } from './types';

const TAB_DEFS: { id: TabId; label: string; permission: string }[] = [
  { id: 'overview', label: 'Visão geral', permission: PERMISSION.viewHistory },
  { id: 'config', label: 'Configuração', permission: PERMISSION.manageConfig },
  { id: 'members', label: 'Membros', permission: PERMISSION.manageConfig },
  { id: 'reminders', label: 'Avisos', permission: PERMISSION.manageConfig },
  { id: 'history', label: 'Histórico', permission: PERMISSION.viewHistory },
];

const PANEL_ID = 'splunk-panel';

/** Único item do menu: visão geral, configuração, membros, avisos e histórico, em abas (`?tab=`). */
export function SplunkPage() {
  const { can } = usePermissions();
  const [params, setParams] = useSearchParams();
  const tabs = TAB_DEFS.filter((t) => can(t.permission));
  const requested = params.get('tab');
  const active = tabs.find((t) => t.id === requested)?.id ?? tabs[0]?.id;

  if (!active) {
    return (
      <PluginPage title="Splunk On-Call">
        <EmptyState>Você não tem permissão para ver esta integração.</EmptyState>
      </PluginPage>
    );
  }

  const select = (id: TabId) => setParams(id === 'overview' ? {} : { tab: id });

  return (
    <PluginPage title="Splunk On-Call" description="Quem recebe a chamada conforme a escala de plantão.">
      <Tabs label="Seções do Splunk On-Call" tabs={tabs} active={active} onSelect={select} panelId={PANEL_ID} />
      <div id={PANEL_ID} role="tabpanel" aria-labelledby={`${PANEL_ID}-tab-${active}`} className="splunk-tab-panel">
        {active === 'overview' && <StatusPage />}
        {active === 'config' && <ConfigForm />}
        {active === 'members' && <MembersPage />}
        {active === 'reminders' && <RemindersTab />}
        {active === 'history' && <HistoryPage />}
      </div>
    </PluginPage>
  );
}
