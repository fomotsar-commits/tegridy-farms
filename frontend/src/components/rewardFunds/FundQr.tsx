import { Cuer } from 'cuer';

/**
 * A fund's address as a QR code, for a phone wallet to scan off another screen. Drawn with cuer,
 * as the wallet modal's WalletConnect code is (SolanaWalletModal.tsx: RainbowKit's own QR parts,
 * already in the eager vendor-wagmi chunk): dark cells on white whatever the theme, because phone
 * cameras read that. It holds the bare address, so the wallet lets the sender pick the coin; a
 * `solana:` link would open a SOL send.
 */
export function FundQr({ address, label, size = 104 }: { address: string; label: string; size?: number }) {
  return (
    <div className="shrink-0 rounded-[10px] p-2 w-max" style={{ background: '#fff', color: '#000' }} data-fund-qr={address}>
      <Cuer.Root errorCorrection="medium" size={size} value={address} role="img" aria-label={label}>
        <Cuer.Cells fill="currentColor" radius={1} />
        <Cuer.Finder fill="currentColor" radius={0.25} />
      </Cuer.Root>
    </div>
  );
}
