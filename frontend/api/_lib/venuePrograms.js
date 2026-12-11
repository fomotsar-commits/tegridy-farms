// The four live Solana venue programs and the vault that holds them: data only, so the trust
// card can name every row (and say "not read" for one) even when the server could not be
// reached. api/_lib/vault-queue.js reads them; its test pins each address to its registry row
// (scripts/addresses.json). Addresses whole, never truncated.

/** addresses.json `squads-vault`: vault 0 of the multisig. */
export const VAULT = "GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd";

/** The four live venue programs, their program data accounts and the upgrade key the registry names (solanaFields). */
export const VENUE_PROGRAMS = Object.freeze([
  Object.freeze({ id: "cp-swap-program-restart", name: "Swap pool program", program: "EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT", programData: "F475omgJMd5mnDXJFyjHTkg9zs7WSb6ek9dFoUmUvi5V", upgradeAuthority: VAULT }),
  Object.freeze({ id: "range-clmm-program", name: "Range pool program", program: "7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso", programData: "5MsddzsfUWfEWixTynrss4MMjnD3dneFFkdm4XpCqMWG", upgradeAuthority: VAULT }),
  Object.freeze({ id: "bayla-ladder-program", name: "Lock ladder program", program: "EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ", programData: "FormQpVVwmM3Rpyh6qrpCLmMRuPamTvV6vx7VD8yt3Dw", upgradeAuthority: VAULT }),
  Object.freeze({ id: "tegridy-launch-program-restart", name: "Launch program", program: "64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2", programData: "EQ8GJTuNRuwcpMuAPSkWU2osMfLaMjJqyspFXjwe1LD4", upgradeAuthority: VAULT }),
]);
