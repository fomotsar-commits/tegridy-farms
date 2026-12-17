import { ConnectButton } from '@rainbow-me/rainbowkit';
import { CONNECT_ETHEREUM_WALLET } from '../../lib/copy';

/** HyperEVM is signed with the same wallets as Ethereum: the site's own list opens. */
export function ConnectHyperEvm({ className }: { className: string }) {
  return (
    <ConnectButton.Custom>
      {({ openConnectModal, mounted }) => (
        <button type="button" onClick={openConnectModal} disabled={!mounted} className={className}>
          {CONNECT_ETHEREUM_WALLET}
        </button>
      )}
    </ConnectButton.Custom>
  );
}
