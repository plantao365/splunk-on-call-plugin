import { useState } from 'react';
import { api } from '@plantao365/web-sdk';
import { InfoHint } from './InfoHint';
import { StateRow } from './StateRow';
import { apiPath, type SplunkConfig } from './types';

interface Props {
  config: SplunkConfig;
  onChange(config: SplunkConfig): void;
}

/** Liga a routing key à política: a salva (sem digitar) ou a informada. */
function useLink({ config, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const link = async (typed: string) => {
    setBusy(true);
    try {
      await api.post(apiPath('/routing-key'), typed ? { routingKey: typed } : {}, {
        successMessage: 'Routing key ligada à política.',
      });
      onChange({
        ...config,
        routingKeyLinked: true,
        secrets: typed
          ? { ...config.secrets, routingKey: { set: true, hint: `••••${typed.slice(-4)}` } }
          : config.secrets,
      });
      return true;
    } catch {
      // erro exibido pelo toast do host
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, link };
}

/**
 * Linha de estado da routing key. O plugin cria `plantao365-<equipe>` e a liga à política ao criá-la;
 * aqui dá para ligar de novo quando a criação automática falhou, ou informar o nome quando não há chave.
 */
export function RoutingKeyRow(props: Props) {
  const { config } = props;
  const { busy, link } = useLink(props);
  const [routingKey, setRoutingKey] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const isSet = config.secrets.routingKey.set;

  if (!isSet) {
    return (
      <StateRow
        label="Routing key"
        tag="Não ligada"
        tone="warn"
        action={
          <button
            type="button"
            className="btn sm"
            disabled={busy || routingKey.trim() === ''}
            onClick={() => void link(routingKey.trim()).then((ok) => ok && setRoutingKey(''))}
          >
            Ligar
          </button>
        }
      >
        <input
          type="text"
          autoComplete="off"
          aria-label="Routing key"
          placeholder="Nome da routing key a criar"
          value={routingKey}
          onChange={(e) => setRoutingKey(e.target.value)}
        />
      </StateRow>
    );
  }
  return (
    <StateRow
      label="Routing key"
      tag={config.routingKeyLinked ? 'Ligada' : 'A ligar'}
      tone={config.routingKeyLinked ? 'ok' : 'warn'}
      action={
        <button type="button" className="btn sm" disabled={busy} onClick={() => void link('')}>
          Religar
        </button>
      }
    >
      Padrão do time, criada com a política
      <InfoHint
        label="Sobre a routing key"
        title="Sobre a routing key"
        open={helpOpen}
        onOpen={() => setHelpOpen(true)}
        onClose={() => setHelpOpen(false)}
      >
        <p>
          É ela que leva os incidentes ao escalonamento. Religar refaz o vínculo com a política sem trocar a chave.
          Só use outra chave (em Avançado) se o Splunk já usa uma.
        </p>
      </InfoHint>
    </StateRow>
  );
}

/** Troca por outra routing key (avançado): só quando o Splunk já usa uma chave própria. */
export function RoutingKeyOverride(props: Props) {
  const { busy, link } = useLink(props);
  const [routingKey, setRoutingKey] = useState('');
  return (
    <div className="ui-field">
      <label htmlFor="splunk-routing-key-override">Usar outra routing key</label>
      <span className="splunk-inline">
        <input
          id="splunk-routing-key-override"
          type="password"
          autoComplete="off"
          placeholder={`${props.config.secrets.routingKey.hint ?? '••••'} (a atual)`}
          value={routingKey}
          onChange={(e) => setRoutingKey(e.target.value)}
        />
        <button
          type="button"
          className="btn sm"
          disabled={busy || routingKey.trim() === ''}
          onClick={() => void link(routingKey.trim()).then((ok) => ok && setRoutingKey(''))}
        >
          Trocar routing key
        </button>
      </span>
    </div>
  );
}
