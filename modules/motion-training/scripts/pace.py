"""Train phase speed and takeoff readiness on labelled Rapier observations."""
from latent import fit, np, sys, json

rows = np.asarray(json.load(sys.stdin))
x = rows[:, :6]
phase,height,tilt,vertical,spin,foot = x.T
# Energy and foot placement determine when it is safe to shift onto the feet.
wait = np.clip((vertical-.25)*.7 + (spin-1.5)*.13,0,1)
ready = (1-wait)*np.clip((.48-height)*6,0,1)
rate = np.clip(1.32 - .37*tilt*(1-phase) - .16*vertical - .055*spin
               - .26*np.maximum(0,foot-.08)*phase, .58, 1.3)
net = fit(x,np.c_[ready,rate],28,4400,np.random.default_rng(418))
print(json.dumps(net,separators=(',',':')))
