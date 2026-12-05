import { useState } from 'react';
import { api } from '@plantao365/web-sdk';
import { InfoHint } from './InfoHint';
import { apiPath, type SplunkConfig } from './types';

/**
 * Routing key da política. O plugin cria `plantao365-<equipe>` e a liga à política ao criá-la; aqui
 * dá para conferir, trocar por outra ou ligar de novo quando a criação automática falhou.
 */
export function RoutingKeyField({ config, onChange }: { config: SplunkConfig; onChange(config: SplunkConfig): void }) {
  const [routingKey, setRoutingKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const isSet = config.secrets.routingKey.set;

  const link = async () => {
    setBusy(true);
    try {
      const typed = routingKey.trim();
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
      setRoutingKey('');
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ui-field ui-field--wide">
      <span className="splunk-label-row">
        <label htmlFor="splunk-routing-key">Routing key</label>
        {isSet && (
          <InfoHint
            label="Sobre a routing key"
            title="Sobre a routing key"
            open={helpOpen}
            onOpen={() => setHelpOpen(true)}
            onClose={() => setHelpOpen(false)}
          >
            <p>
              Criada junto com a política: é ela que leva os incidentes ao escalonamento. Só troque se o Splunk já usa
              outra.
            </p>
          </InfoHint>
        )}
      </span>
      <span className="splunk-inline">
        <input
          id="splunk-routing-key"
          type="password"
          autoComplete="off"
          value={routingKey}
          placeholder={
            isSet ? `${config.secrets.routingKey.hint ?? '••••'} (em branco usa a salva)` : 'Nome da routing key a criar'
          }
          onChange={(e) => setRoutingKey(e.target.value)}
        />
        <button
          type="button"
          className="btn sm"
          disabled={busy || (routingKey.trim() === '' && !isSet)}
          onClick={() => void link()}
        >
          {routingKey.trim() === '' ? 'Ligar novamente' : 'Trocar routing key'}
        </button>
      </span>
      {!isSet && (
        <span>
          Sem routing key a política só recebe incidentes escalados por outra política (aviso do Splunk). Informe um
          nome e ligue.
        </span>
      )}
    </div>
  );
}
