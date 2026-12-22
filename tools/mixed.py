# mixed.py FILE SIG_B64 THROWAWAY_PUB_B64 PRODUCTION_PUB_B64
# Exit 0 if FILE was signed with the throwaway private key while the production public key was hashed in.
import sys, base64, hashlib
p = 2**255 - 19
d = -121665 * pow(121666, p - 2, p) % p
I = pow(2, (p - 1) // 4, p)
def add(P, Q):
    A = (P[1]-P[0])*(Q[1]-Q[0]) % p; B = (P[1]+P[0])*(Q[1]+Q[0]) % p
    C = 2*P[3]*Q[3]*d % p; D = 2*P[2]*Q[2] % p
    E, F, G, H = B-A, D-C, D+C, B+A
    return (E*F % p, G*H % p, F*G % p, E*H % p)
def mul(s, P):
    Q = (0, 1, 1, 0)
    while s:
        if s & 1: Q = add(Q, P)
        P = add(P, P); s >>= 1
    return Q
def point(b):
    y = int.from_bytes(b, 'little'); sign = y >> 255; y &= (1 << 255) - 1
    x2 = (y*y - 1) * pow(d*y*y + 1, p - 2, p) % p
    x = pow(x2, (p + 3) // 8, p)
    if (x*x - x2) % p: x = x * I % p
    assert (x*x - x2) % p == 0
    if x & 1 != sign: x = p - x
    return (x, y, 1, x*y % p)
def same(P, Q): return (P[0]*Q[2] - Q[0]*P[2]) % p == 0 and (P[1]*Q[2] - Q[1]*P[2]) % p == 0
B = point((4 * pow(5, p - 2, p) % p).to_bytes(32, 'little'))
def ok(msg, sig, signer, hashed):
    h = int.from_bytes(hashlib.sha512(sig[:32] + hashed + msg).digest(), 'little')
    return same(mul(int.from_bytes(sig[32:], 'little'), B), add(point(sig[:32]), mul(h, point(signer))))
if __name__ == '__main__':
    msg = open(sys.argv[1], 'rb').read(); sig, throwaway, production = map(base64.b64decode, sys.argv[2:5])
    print(sys.argv[1], 'plain', ok(msg, sig, throwaway, throwaway), 'mixed', ok(msg, sig, throwaway, production))
    sys.exit(0 if ok(msg, sig, throwaway, production) else 1)
