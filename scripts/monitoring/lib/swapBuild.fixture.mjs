// The swap alarm's three answers from production, captured 2026-12-16 16:42 UTC by one run of
// swapBuildWatch.mjs against https://memetics.finance (the site's own /api/jupiter proxy): each
// pair's quote as Jupiter priced it, and the unsigned transaction it built for PROBE_USER, a
// public exchange wallet. Nothing was signed or sent; every value is public. All three judged ok.
// The quotes are trimmed: each route step keeps its DEX, coins and amounts but not its pool
// address (a secret scanner reads one as a key), and Jupiter's own reports are left out. Every
// field the alarm or the site's check reads is as captured, and the transactions are whole.

export const LIVE_2026_12_16 = [
  {
    "id": "sol-usdc",
    "quotePath": "/api/jupiter/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=10000000&slippageBps=50&swapMode=ExactIn&restrictIntermediateTokens=true&instructionVersion=V2&platformFeeBps=5",
    "quote": {
      "inputMint": "So11111111111111111111111111111111111111112",
      "inAmount": "10000000",
      "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "outAmount": "535300",
      "otherAmountThreshold": "532624",
      "swapMode": "ExactIn",
      "slippageBps": 50,
      "platformFee": {
        "amount": "267",
        "feeBps": 5
      },
      "priceImpactPct": "0.0001920899833505620110603341",
      "routePlan": [
        {
          "swapInfo": {
            "label": "PancakeSwap",
            "inputMint": "So11111111111111111111111111111111111111112",
            "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            "inAmount": "10000000",
            "outAmount": "535567"
          },
          "percent": null,
          "bps": 10000
        }
      ],
      "contextSlot": 482274991,
      "instructionVersion": "V2",
      "transactionVersion": 0
    },
    "swapTransaction": "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAFC0jAG1BZAFRV2dywxrzs3LT7Wy6rwamoK1c5K6qkDwTmDYTBcZh4nuZY/ExVoXe+VhcKeYw1s4VzwTqmZSIGHCwnxx3HV1ZWeibCUhugTl141gDVQ3d2zDZhDysEAYhMmWcQtKbY2pt334csiHsVoX+x2Tr8PS5yCla2nMVL9laVvFpNzzp4fLdJRWTf8f1cUr0vDPwmU6JdnKCumajf4VbexN5EZPC5fF7Dn+SK+CEsx3/tGVLagUl0jVROYkvrAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAAAEedVb8jHAbu50xW7OaBUH/bGy3qP0jlECsc2iVrwTjwbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCptD/6J/XX9kp0wJsfKVh53ksJqzbfyd1RSzIap7OM5egXRqUiUbJ4LxMnmaQ1UssIF1tTmoJ1xhQuGSdKovAZUAYHAAUCwFwVAAcACQO5eQAAAAAAAAYCAAEMAgAAAICWmAAAAAAACQEBAREIGQABBRARCQkICggCEwASDQEFDw4LCQMMBAgnu2T6zDHErxSAlpgAAAAAAAQrCAAAAAAAMgAFAAAAAQAAABoQJwABCQMBAAABCQHbmnS6xbYPC1VpIdJbP5ltCmYOdNvw0BrXrFp23jZpFgUbHiQiJQQDGh8j"
  },
  {
    "id": "sol-bayla",
    "quotePath": "/api/jupiter/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump&amount=10000000&slippageBps=50&swapMode=ExactIn&restrictIntermediateTokens=true&instructionVersion=V2&platformFeeBps=50",
    "quote": {
      "inputMint": "So11111111111111111111111111111111111111112",
      "inAmount": "10000000",
      "outputMint": "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump",
      "outAmount": "2247938675",
      "otherAmountThreshold": "2236698982",
      "swapMode": "ExactIn",
      "slippageBps": 50,
      "platformFee": {
        "amount": "11296174",
        "feeBps": 50
      },
      "priceImpactPct": "0.0020922456319399173996628703",
      "routePlan": [
        {
          "swapInfo": {
            "label": "Pump.fun Amm",
            "inputMint": "So11111111111111111111111111111111111111112",
            "outputMint": "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump",
            "inAmount": "10000000",
            "outAmount": "2259234849"
          },
          "percent": null,
          "bps": 10000
        }
      ],
      "contextSlot": 482275012,
      "instructionVersion": "V2",
      "transactionVersion": 0
    },
    "swapTransaction": "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAGC0jAG1BZAFRV2dywxrzs3LT7Wy6rwamoK1c5K6qkDwTmDYTBcZh4nuZY/ExVoXe+VhcKeYw1s4VzwTqmZSIGHCwb0BR10NP+Py/CjWkfgN/9yB1whA0/xcAzHpCadN9F4UuQC4/hUrltb0y36qLByAwdFLy93SrBEot5CcIW5WHdzvjwilX+74BDasPRCS4WgHcE5i97PuUpx9a1Lg3dCLUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMGRm/lIRcy/+ytunLDm+e8jOW7xfcSayxDmzpAAAAABHnVW/IxwG7udMVuzmgVB/2xst6j9I5RArHNola8E48G3fbh12Whk9nL4UbO63msHLSF7V9bN5E6jPWFfv8AqYyXJY9OJInxuz0QKRSODYMLWhOZ2v8QhASOe9jb6fhZtD/6J/XX9kp0wJsfKVh53ksJqzbfyd1RSzIap7OM5ejv/bRZysegAfihoYBCus3qFSNIc129bUiRHvrfSoPjbAcGAAUC4qkBAAYACQMHPwAAAAAAAAUCAAEMAgAAAICWmAAAAAAACAEBAREJBgADABMFEAEBBx8AAQMPEwgQBwoHAhENABQTDwMBCw4QCAUEEgwVEQAHKLtk+swxxK8UgJaYAAAAAABz0vyFAAAAADIAMgAAAAEAAADBABAnAAEIAwEAAAEJAXhN04tWb7VjRQ8ko9XC3jMjUwcLAf5rbQ2UlcjGNzyyBFlVUVcHBREPFk0MDg=="
  },
  {
    "id": "bayla-usdc",
    "quotePath": "/api/jupiter/swap/v1/quote?inputMint=7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=2247938675&slippageBps=50&swapMode=ExactIn&restrictIntermediateTokens=true&instructionVersion=V2&platformFeeBps=50",
    "quote": {
      "inputMint": "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump",
      "inAmount": "2247938675",
      "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "outAmount": "518987",
      "otherAmountThreshold": "516393",
      "swapMode": "ExactIn",
      "slippageBps": 50,
      "platformFee": {
        "amount": "2607",
        "feeBps": 50
      },
      "priceImpactPct": "0.0188895947370020576120501165",
      "routePlan": [
        {
          "swapInfo": {
            "label": "Pump.fun Amm",
            "inputMint": "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump",
            "outputMint": "So11111111111111111111111111111111111111112",
            "inAmount": "2247938675",
            "outAmount": "9742576"
          },
          "percent": null,
          "bps": 10000
        },
        {
          "swapInfo": {
            "label": "Meteora DLMM Pro",
            "inputMint": "So11111111111111111111111111111111111111112",
            "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            "inAmount": "9742576",
            "outAmount": "521594"
          },
          "percent": null,
          "bps": 10000
        }
      ],
      "contextSlot": 482275031,
      "instructionVersion": "V2",
      "transactionVersion": 0
    },
    "swapTransaction": "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAFDkjAG1BZAFRV2dywxrzs3LT7Wy6rwamoK1c5K6qkDwTmDYTBcZh4nuZY/ExVoXe+VhcKeYw1s4VzwTqmZSIGHCwnxx3HV1ZWeibCUhugTl141gDVQ3d2zDZhDysEAYhMmUJ573NB/sXs5t7IaaNrbBpkfQlHGp1vGCerYXuELuFLS5ALj+FSuW1vTLfqosHIDB0UvL3dKsESi3kJwhblYd2bOs5Y8uUXiDNeULMy2wav6K2Z8HaWnNQUxCS9Luos2c748IpV/u+AQ2rD0QkuFoB3BOYvez7lKcfWtS4N3Qi13sTeRGTwuXxew5/kivghLMd/7RlS2oFJdI1UTmJL6wDwlBk7m2t2kqpf4ZfQC9D7nqAgIkubOWhTrnk8uwO2WQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAAAEedVb8jHAbu50xW7OaBUH/bGy3qP0jlECsc2iVrwTjwbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCptD/6J/XX9kp0wJsfKVh53ksJqzbfyd1RSzIap7OM5ehi/ucEVBUJAgzjpYZ6C231sGICYt6ukM0z+G3JTRKyOwQKAAUCwFwVAAoACQPveAAAAAAAAAs1AAQHHB4ZDAsNCwIaEAAdHBgEAQ4RGQwJBhsPHxoACxIWIRIUFQEHEhgeEwAMDBcgEgUDCAsxu2T6zDHErxRz0vyFAAAAAEvrBwAAAAAAMgAyAAAAAgAAAMIAECcAAdIAAAAAECcBAgwDAQAAAQkCeE3Ti1ZvtWNFDySj1cLeMyNTBwsB/mttDZSVyMY3PLIEWVVRVwlkBREPFk0MaQ7vVIQIDyOSxVIxayxwsgvQamT1w/tHzWviH0BUy1I6NAXr6PDn7gLt7w=="
  }
];
