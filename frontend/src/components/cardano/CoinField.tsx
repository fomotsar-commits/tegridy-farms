import type { Ref } from 'react';
import { cardanoscanToken } from '../../lib/cardano/format';
import { coinArt } from '../../lib/coinArt';
import { CoinDisc } from '../pour/CoinDisc';
import { inputCls, inputStyle } from '../solana/curve/uiFormat';
import { CopyButton } from '../ui/CopyButton';
import { SheetField } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { CoinId } from './parts';
import type { CoinRead } from './useCoin';

/** The coin paired with ADA: its whole id in a box, and under it which coin the chain says that is. */
export function CoinField({ text, onText, disabled, coin, boxRef }: { text: string; onText: (t: string) => void; disabled: boolean; coin: CoinRead; boxRef?: Ref<HTMLInputElement> }) {
  const { token, info, known } = coin;
  const read = info === null || info === 'loading' ? null : info;
  return (
    <div>
      <SheetField
        label="The coin paired with ADA"
        hint="Its policy id and name, as hex"
        error={text.trim() !== '' && !token ? 'Not a coin id: 56 hex characters of policy id, then the name in hex' : null}
      >
        {(a11y) => (
          <input
            {...a11y}
            ref={boxRef}
            type="text"
            className={`${inputCls} font-mono disabled:opacity-60`}
            style={inputStyle}
            autoComplete="off"
            spellCheck={false}
            placeholder="policy id + name"
            value={text}
            disabled={disabled}
            onChange={(e) => onText(e.target.value)}
          />
        )}
      </SheetField>
      {token && (
        <div data-testid="cardano-pools-coin" data-fx-other-chains-reveal="">
          {info === 'loading' && <p role="status" className="text-[12.5px] text-white/70">Reading the coin…</p>}
          {read?.status === 'unread' && <Tell tone="bad" short={`The coin was not read (${read.reason})`} />}
          {read?.status === 'ok' && read.data === null && <Tell tone="bad" short="The chain has no record of this coin yet. Check the id" />}
          {known && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <CoinDisc symbol={known.ticker ?? known.name ?? 'Coin'} logo={coinArt('cardano', token.policyId + token.assetName)} />
                <span className="text-[15px] text-white font-semibold">{known.ticker ?? known.name ?? 'This coin'}</span>
                {known.name && known.ticker && known.name !== known.ticker && <span className="text-[12px] text-white/65">{known.name}</span>}
                <CopyButton text={token.policyId + token.assetName} display="Copy id" className="min-h-[44px] px-1 text-[12px] underline" />
                <a href={cardanoscanToken(token.policyId, token.assetName)} target="_blank" rel="noopener noreferrer nofollow" className="min-h-[44px] px-1 inline-flex items-center text-[12px] underline">
                  Cardanoscan
                </a>
              </div>
              <CoinId coin={token} ticker={known.ticker ?? known.name} />
              <Tell short="Anyone can copy a name: check the policy id"><p>Anyone can mint a coin with any name. The policy id is what makes it this coin.</p></Tell>
              {known.decimals === null && <Tell tone="warn" short="No decimals on record: amounts are whole units" />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
