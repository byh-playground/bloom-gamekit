// NIP-01/BIP340 signaling. These short-lived keys identify a signaling session,
// never a wallet. JavaScript BigInt arithmetic is not constant-time.

class NostrCrypto {
    static nostrMod(nostrValue, nostrModulus = NOSTR_FIELD) {
        const NOSTR_REMAINDER = nostrValue % nostrModulus;
        return NOSTR_REMAINDER < 0n ? NOSTR_REMAINDER + nostrModulus : NOSTR_REMAINDER;
    }

    static nostrPow(nostrBase, nostrExponent) {
        let nostrResult = 1n;
        nostrBase = NostrCrypto.nostrMod(nostrBase);
        while (nostrExponent > 0n) {
            if (nostrExponent & 1n) {
                nostrResult = NostrCrypto.nostrMod(nostrResult * nostrBase);
            }
            nostrBase = NostrCrypto.nostrMod(nostrBase * nostrBase);
            nostrExponent >>= 1n;
        }
        return nostrResult;
    }

    static nostrDouble(nostrPoint) {
        const [NOSTR_X, NOSTR_Y, NOSTR_Z] = nostrPoint;
        if (NOSTR_Z === 0n || NOSTR_Y === 0n) {
            return NOSTR_INFINITY;
        }
        const NOSTR_A = NostrCrypto.nostrMod(NOSTR_X * NOSTR_X);
        const NOSTR_B = NostrCrypto.nostrMod(NOSTR_Y * NOSTR_Y);
        const NOSTR_C = NostrCrypto.nostrMod(NOSTR_B * NOSTR_B);
        const NOSTR_D = NostrCrypto.nostrMod(
            2n * (NostrCrypto.nostrMod((NOSTR_X + NOSTR_B) ** 2n) - NOSTR_A - NOSTR_C),
        );
        const NOSTR_E = NostrCrypto.nostrMod(3n * NOSTR_A);
        const NOSTR_NEXT_X = NostrCrypto.nostrMod(NOSTR_E * NOSTR_E - 2n * NOSTR_D);
        return [
            NOSTR_NEXT_X,
            NostrCrypto.nostrMod(NOSTR_E * (NOSTR_D - NOSTR_NEXT_X) - 8n * NOSTR_C),
            NostrCrypto.nostrMod(2n * NOSTR_Y * NOSTR_Z),
        ];
    }

    static nostrAdd(nostrLeft, nostrRight) {
        if (nostrLeft[2] === 0n) {
            return nostrRight;
        }
        if (nostrRight[2] === 0n) {
            return nostrLeft;
        }
        const [NOSTR_X1, NOSTR_Y1, NOSTR_Z1] = nostrLeft;
        const [NOSTR_X2, NOSTR_Y2, NOSTR_Z2] = nostrRight;
        const NOSTR_Z1_SQUARED = NostrCrypto.nostrMod(NOSTR_Z1 * NOSTR_Z1);
        const NOSTR_Z2_SQUARED = NostrCrypto.nostrMod(NOSTR_Z2 * NOSTR_Z2);
        const NOSTR_U1 = NostrCrypto.nostrMod(NOSTR_X1 * NOSTR_Z2_SQUARED);
        const NOSTR_U2 = NostrCrypto.nostrMod(NOSTR_X2 * NOSTR_Z1_SQUARED);
        const NOSTR_S1 = NostrCrypto.nostrMod(NOSTR_Y1 * NOSTR_Z2_SQUARED * NOSTR_Z2);
        const NOSTR_S2 = NostrCrypto.nostrMod(NOSTR_Y2 * NOSTR_Z1_SQUARED * NOSTR_Z1);
        if (NOSTR_U1 === NOSTR_U2) {
            return NOSTR_S1 === NOSTR_S2 ? NostrCrypto.nostrDouble(nostrLeft) : NOSTR_INFINITY;
        }
        const NOSTR_H = NostrCrypto.nostrMod(NOSTR_U2 - NOSTR_U1);
        const NOSTR_I = NostrCrypto.nostrMod(4n * NOSTR_H * NOSTR_H);
        const NOSTR_J = NostrCrypto.nostrMod(NOSTR_H * NOSTR_I);
        const NOSTR_R = NostrCrypto.nostrMod(2n * (NOSTR_S2 - NOSTR_S1));
        const NOSTR_V = NostrCrypto.nostrMod(NOSTR_U1 * NOSTR_I);
        const NOSTR_NEXT_X = NostrCrypto.nostrMod(NOSTR_R * NOSTR_R - NOSTR_J - 2n * NOSTR_V);
        return [
            NOSTR_NEXT_X,
            NostrCrypto.nostrMod(NOSTR_R * (NOSTR_V - NOSTR_NEXT_X) - 2n * NOSTR_S1 * NOSTR_J),
            NostrCrypto.nostrMod(((NOSTR_Z1 + NOSTR_Z2) ** 2n - NOSTR_Z1_SQUARED - NOSTR_Z2_SQUARED) * NOSTR_H),
        ];
    }

    static nostrMultiply(nostrScalar, nostrPoint = NOSTR_GENERATOR) {
        let nostrResult = NOSTR_INFINITY;
        while (nostrScalar > 0n) {
            if (nostrScalar & 1n) {
                nostrResult = NostrCrypto.nostrAdd(nostrResult, nostrPoint);
            }
            nostrPoint = NostrCrypto.nostrDouble(nostrPoint);
            nostrScalar >>= 1n;
        }
        return nostrResult;
    }

    static nostrAffine(nostrPoint) {
        if (nostrPoint[2] === 0n) {
            return null;
        }
        const NOSTR_INVERSE = NostrCrypto.nostrPow(nostrPoint[2], NOSTR_FIELD - 2n);
        const NOSTR_INVERSE_SQUARED = NostrCrypto.nostrMod(NOSTR_INVERSE * NOSTR_INVERSE);
        return [
            NostrCrypto.nostrMod(nostrPoint[0] * NOSTR_INVERSE_SQUARED),
            NostrCrypto.nostrMod(nostrPoint[1] * NOSTR_INVERSE_SQUARED * NOSTR_INVERSE),
        ];
    }

    static nostrLiftX(nostrX) {
        if (nostrX >= NOSTR_FIELD) {
            return null;
        }
        const NOSTR_C = NostrCrypto.nostrMod(nostrX ** 3n + 7n);
        const NOSTR_Y = NostrCrypto.nostrPow(NOSTR_C, (NOSTR_FIELD + 1n) / 4n);
        if (NostrCrypto.nostrMod(NOSTR_Y * NOSTR_Y) !== NOSTR_C) {
            return null;
        }
        return [nostrX, NOSTR_Y & 1n ? NOSTR_FIELD - NOSTR_Y : NOSTR_Y, 1n];
    }

    static nostrRequireBytes(nostrValue, nostrLength, nostrName) {
        if (!(nostrValue instanceof Uint8Array) || nostrValue.length !== nostrLength) {
            throw new TypeError(`${nostrName} must be a ${nostrLength}-byte Uint8Array`);
        }
        return new Uint8Array(nostrValue);
    }

    static nostrBytesToNumber(nostrBytes) {
        let nostrValue = 0n;
        for (const NOSTR_BYTE of nostrBytes) {
            nostrValue = (nostrValue << 8n) | BigInt(NOSTR_BYTE);
        }
        return nostrValue;
    }

    static nostrNumberToBytes(nostrValue) {
        const NOSTR_BYTES = new Uint8Array(32);
        for (let nostrIndex = 31; nostrIndex >= 0; nostrIndex--) {
            NOSTR_BYTES[nostrIndex] = Number(nostrValue & 255n);
            nostrValue >>= 8n;
        }
        return NOSTR_BYTES;
    }

    static nostrToHex(nostrBytes) {
        return Array.from(nostrBytes, (nostrByte) => nostrByte.toString(16).padStart(2, '0')).join('');
    }

    static nostrFromHex(nostrHex) {
        return Uint8Array.from(nostrHex.match(/../g), (nostrByte) => parseInt(nostrByte, 16));
    }

    static nostrConcat(...nostrParts) {
        const NOSTR_BYTES = new Uint8Array(
            nostrParts.reduce((nostrSize, nostrPart) => nostrSize + nostrPart.length, 0),
        );
        let nostrOffset = 0;
        for (const NOSTR_PART of nostrParts) {
            NOSTR_BYTES.set(NOSTR_PART, nostrOffset);
            nostrOffset += NOSTR_PART.length;
        }
        return NOSTR_BYTES;
    }

    static nostrRequireCrypto(nostrCryptoImpl, nostrRandom = false) {
        if (
            !nostrCryptoImpl?.subtle ||
            typeof nostrCryptoImpl.subtle.digest !== 'function' ||
            (nostrRandom && typeof nostrCryptoImpl.getRandomValues !== 'function')
        ) {
            throw new Error('Nostr signaling requires WebCrypto SHA-256 and secure randomness (use HTTPS)');
        }
    }

    static async nostrHash(nostrBytes, nostrCryptoImpl) {
        NostrCrypto.nostrRequireCrypto(nostrCryptoImpl);
        return new Uint8Array(await nostrCryptoImpl.subtle.digest('SHA-256', nostrBytes));
    }

    static async nostrTaggedHash(nostrTag, nostrBytes, nostrCryptoImpl) {
        const NOSTR_TAG_HASH = await NostrCrypto.nostrHash(NOSTR_ENCODER.encode(nostrTag), nostrCryptoImpl);
        return NostrCrypto.nostrHash(
            NostrCrypto.nostrConcat(NOSTR_TAG_HASH, NOSTR_TAG_HASH, nostrBytes),
            nostrCryptoImpl,
        );
    }

    static nostrPublicKey(nostrSecret) {
        const NOSTR_SECRET_COPY = NostrCrypto.nostrRequireBytes(nostrSecret, 32, 'secret');
        try {
            const NOSTR_SCALAR = NostrCrypto.nostrBytesToNumber(NOSTR_SECRET_COPY);
            if (NOSTR_SCALAR === 0n || NOSTR_SCALAR >= NOSTR_ORDER) {
                throw new RangeError('Invalid secp256k1 secret');
            }
            return NostrCrypto.nostrNumberToBytes(NostrCrypto.nostrAffine(NostrCrypto.nostrMultiply(NOSTR_SCALAR))[0]);
        } finally {
            NOSTR_SECRET_COPY.fill(0);
        }
    }

    static async nostrVerify(nostrSignature, nostrMessage, nostrPublic, nostrCryptoImpl) {
        if (
            !(nostrSignature instanceof Uint8Array) ||
            nostrSignature.length !== 64 ||
            !(nostrMessage instanceof Uint8Array) ||
            nostrMessage.length !== 32 ||
            !(nostrPublic instanceof Uint8Array) ||
            nostrPublic.length !== 32
        ) {
            return false;
        }
        const NOSTR_SIGNATURE_COPY = new Uint8Array(nostrSignature);
        const NOSTR_MESSAGE_COPY = new Uint8Array(nostrMessage);
        const NOSTR_PUBLIC_COPY = new Uint8Array(nostrPublic);
        const NOSTR_POINT = NostrCrypto.nostrLiftX(NostrCrypto.nostrBytesToNumber(NOSTR_PUBLIC_COPY));
        const NOSTR_R = NostrCrypto.nostrBytesToNumber(NOSTR_SIGNATURE_COPY.subarray(0, 32));
        const NOSTR_S = NostrCrypto.nostrBytesToNumber(NOSTR_SIGNATURE_COPY.subarray(32));
        if (!NOSTR_POINT || NOSTR_R >= NOSTR_FIELD || NOSTR_S >= NOSTR_ORDER) {
            return false;
        }
        const NOSTR_CHALLENGE =
            NostrCrypto.nostrBytesToNumber(
                await NostrCrypto.nostrTaggedHash(
                    'BIP0340/challenge',
                    NostrCrypto.nostrConcat(
                        NOSTR_SIGNATURE_COPY.subarray(0, 32),
                        NOSTR_PUBLIC_COPY,
                        NOSTR_MESSAGE_COPY,
                    ),
                    nostrCryptoImpl,
                ),
            ) % NOSTR_ORDER;
        const NOSTR_RESULT = NostrCrypto.nostrAffine(
            NostrCrypto.nostrAdd(
                NostrCrypto.nostrMultiply(NOSTR_S),
                NostrCrypto.nostrMultiply(NOSTR_CHALLENGE, [NOSTR_POINT[0], NostrCrypto.nostrMod(-NOSTR_POINT[1]), 1n]),
            ),
        );
        return NOSTR_RESULT !== null && (NOSTR_RESULT[1] & 1n) === 0n && NOSTR_RESULT[0] === NOSTR_R;
    }

    static async nostrSign(nostrMessage, nostrSecret, nostrAuxiliary, nostrCryptoImpl) {
        const NOSTR_MESSAGE_COPY = NostrCrypto.nostrRequireBytes(nostrMessage, 32, 'message');
        const NOSTR_AUXILIARY_COPY = NostrCrypto.nostrRequireBytes(nostrAuxiliary, 32, 'auxiliary randomness');
        const NOSTR_SECRET_COPY = NostrCrypto.nostrRequireBytes(nostrSecret, 32, 'secret');
        let nostrMaskedSecret;
        try {
            const NOSTR_SCALAR = NostrCrypto.nostrBytesToNumber(NOSTR_SECRET_COPY);
            if (NOSTR_SCALAR === 0n || NOSTR_SCALAR >= NOSTR_ORDER) {
                throw new RangeError('Invalid secp256k1 secret');
            }
            const NOSTR_POINT = NostrCrypto.nostrAffine(NostrCrypto.nostrMultiply(NOSTR_SCALAR));
            const NOSTR_NORMALIZED_SECRET = NOSTR_POINT[1] & 1n ? NOSTR_ORDER - NOSTR_SCALAR : NOSTR_SCALAR;
            const NOSTR_PUBLIC = NostrCrypto.nostrNumberToBytes(NOSTR_POINT[0]);
            const NOSTR_AUXILIARY_HASH = await NostrCrypto.nostrTaggedHash(
                'BIP0340/aux',
                NOSTR_AUXILIARY_COPY,
                nostrCryptoImpl,
            );
            nostrMaskedSecret = NostrCrypto.nostrNumberToBytes(NOSTR_NORMALIZED_SECRET);
            for (let nostrIndex = 0; nostrIndex < 32; nostrIndex++) {
                nostrMaskedSecret[nostrIndex] ^= NOSTR_AUXILIARY_HASH[nostrIndex];
            }
            const NOSTR_NONCE =
                NostrCrypto.nostrBytesToNumber(
                    await NostrCrypto.nostrTaggedHash(
                        'BIP0340/nonce',
                        NostrCrypto.nostrConcat(nostrMaskedSecret, NOSTR_PUBLIC, NOSTR_MESSAGE_COPY),
                        nostrCryptoImpl,
                    ),
                ) % NOSTR_ORDER;
            if (NOSTR_NONCE === 0n) {
                throw new Error('BIP340 nonce generation failed');
            }
            const NOSTR_NONCE_POINT = NostrCrypto.nostrAffine(NostrCrypto.nostrMultiply(NOSTR_NONCE));
            const NOSTR_NORMALIZED_NONCE = NOSTR_NONCE_POINT[1] & 1n ? NOSTR_ORDER - NOSTR_NONCE : NOSTR_NONCE;
            const NOSTR_R = NostrCrypto.nostrNumberToBytes(NOSTR_NONCE_POINT[0]);
            const NOSTR_CHALLENGE =
                NostrCrypto.nostrBytesToNumber(
                    await NostrCrypto.nostrTaggedHash(
                        'BIP0340/challenge',
                        NostrCrypto.nostrConcat(NOSTR_R, NOSTR_PUBLIC, NOSTR_MESSAGE_COPY),
                        nostrCryptoImpl,
                    ),
                ) % NOSTR_ORDER;
            const NOSTR_SIGNATURE = NostrCrypto.nostrConcat(
                NOSTR_R,
                NostrCrypto.nostrNumberToBytes(
                    NostrCrypto.nostrMod(
                        NOSTR_NORMALIZED_NONCE + NOSTR_CHALLENGE * NOSTR_NORMALIZED_SECRET,
                        NOSTR_ORDER,
                    ),
                ),
            );
            if (!(await NostrCrypto.nostrVerify(NOSTR_SIGNATURE, NOSTR_MESSAGE_COPY, NOSTR_PUBLIC, nostrCryptoImpl))) {
                throw new Error('BIP340 signature self-check failed');
            }
            return NOSTR_SIGNATURE;
        } finally {
            NOSTR_SECRET_COPY.fill(0);
            NOSTR_AUXILIARY_COPY.fill(0);
            nostrMaskedSecret?.fill(0);
        }
    }
}
const NOSTR_BYTES_TO_NUMBER = NostrCrypto.nostrBytesToNumber;
const NOSTR_TO_HEX = NostrCrypto.nostrToHex;
const NOSTR_FROM_HEX = NostrCrypto.nostrFromHex;
const NOSTR_REQUIRE_CRYPTO = NostrCrypto.nostrRequireCrypto;
const NOSTR_HASH = NostrCrypto.nostrHash;
const NOSTR_PUBLIC_KEY = NostrCrypto.nostrPublicKey;
const NOSTR_VERIFY = NostrCrypto.nostrVerify;
const NOSTR_SIGN = NostrCrypto.nostrSign;
export {
    NOSTR_BYTES_TO_NUMBER as nostrBytesToNumber,
    NOSTR_TO_HEX as nostrToHex,
    NOSTR_FROM_HEX as nostrFromHex,
    NOSTR_REQUIRE_CRYPTO as nostrRequireCrypto,
    NOSTR_HASH as nostrHash,
    NOSTR_PUBLIC_KEY as nostrPublicKey,
    NOSTR_VERIFY as nostrVerify,
    NOSTR_SIGN as nostrSign,
};
const NOSTR_FIELD = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const NOSTR_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export { NOSTR_ORDER as nostrOrder };
const NOSTR_GENERATOR = [
    0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
    0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
    1n,
];
const NOSTR_INFINITY = [0n, 1n, 0n];
const NOSTR_ENCODER = new TextEncoder();
export { NOSTR_ENCODER as nostrEncoder };

/** Low-level 32-byte-message helpers for conformance tests, not wallet signing. */
const NOSTR_CRYPTO = Object.freeze({
    publicKey: NostrCrypto.nostrPublicKey,
    sign: (nostrMessage, nostrSecret, nostrAuxiliary) =>
        NostrCrypto.nostrSign(nostrMessage, nostrSecret, nostrAuxiliary, globalThis.crypto),
    verify: (nostrSignature, nostrMessage, nostrPublic) =>
        NostrCrypto.nostrVerify(nostrSignature, nostrMessage, nostrPublic, globalThis.crypto),
});
export { NOSTR_CRYPTO as nostrCrypto };
