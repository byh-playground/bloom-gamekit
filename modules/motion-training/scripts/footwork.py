"""Distil a 120 Hz movement, stride and landing teacher. stdout is the inference asset."""
from latent import fit, np, sys, json

rng = np.random.default_rng(919)
n = 48000
u = lambda: rng.random(n)
signed = lambda: 2*u()-1
steps = int(sys.argv[1]) if len(sys.argv)>1 else 6500

def train(x, y, width):
    return fit(x, y, width, steps, rng)

# Both horizontal axes share a servo. The launch impulse depends on approach speed and support.
error = signed()*5.1
air = (u()<.32).astype(float)
jump = (u()<.25).astype(float)
speed = u()
support = signed()
drive = train(np.c_[error, air, jump, speed, support],
              np.c_[error*(.15-.085*air), jump*(5.05-.24*speed**2-.12*abs(support))], 24)

# Local step, lift and knee tuck. Phase advances with distance travelled.
phase = u()*2*np.pi
speed = u()
a = signed()*np.pi
x,z = speed*np.cos(a),speed*np.sin(a)
h = u()*(u()<.42)
v = signed()*(h>0)
s,c = np.sin(phase),np.cos(phase)
lift = .118*np.maximum(0,c+.14)*np.minimum(1,speed*2.5)
tuck = np.minimum(1,h*3.3)*(.15+.06*v)
travel = .192*s*(1-.55*h)
stride = train(np.c_[s,c,x,z,speed,h,v],
               np.c_[x*travel+.08*tuck,z*travel,lift*(1-h)+tuck,tuck,np.clip(-c*3+.15,0,1)*(1-h),.025*speed*c*c*(1-h),.085*speed*s*(1-h)],48)

# Balance teacher predicts a bounded pelvis correction in the local body frame.
# Input errors are relative to the moving root, so running is not a disturbance.
t = u()*(u()<.65)
side, forward, vertical = signed()*.18, signed()*.18, signed()*.15
sv, fv, vv = signed()*3, signed()*3, signed()*5
tilt = signed()*.1
gate = np.minimum(1,t*5)
dx = -gate*np.clip(.72*forward+.008*fv,-.10,.10)
dz = -gate*np.clip(.72*side+.008*sv,-.10,.10)
dy = -gate*np.clip(.65*vertical+.012*vv,-.08,.08)
lean = gate*(.7*tilt+.025*fv)
balance = train(np.c_[t,side,forward,vertical,sv,fv,vv,tilt],np.c_[dx,dy,dz,lean]*10,56)
print(json.dumps(dict(drive=drive,stride=stride,balance=balance),separators=(',',':')))
