"""Distil support, action transition and disturbance feedback controllers for 120 Hz."""
from latent import fit, np, sys, json

rng = np.random.default_rng(417)
steps = int(sys.argv[1]) if len(sys.argv)>1 else 7000
n = 60000

def u():
    return rng.random(n)

def signed():
    return u()*2-1

def smooth(x):
    a = np.clip(x,0,1)
    return a*a*(3-2*a)

# An axis of world-space stance memory. Free on swing, replant when overextended.
contact, speed, lift, kick = u(), u(), u(), u()
lift *= (u()<.25)
kick *= (u()<.3)
distance = signed()*.24
grip = smooth((contact-.04)/.45)*smooth(speed*8)*(1-smooth(lift*12))*(1-smooth(kick*4))
plant = fit(np.c_[contact,speed,lift,kick,distance],np.c_[np.clip(distance,-.15,.15)*grip*8],48,steps,rng)

# A soft hand-off. A disrupted stance slows commitment and allows earlier withdrawal.
phase,speed,air = u(),u(),(u()<.4).astype(float)
risk = u()*(u()<.28)
enter = smooth(phase/(.16+.012*speed+.08*risk))
leave = smooth((1-phase)/(.33+.08*risk-.025*air))
mix = enter*leave*(1-.33*risk)
ready = smooth((phase-.84-.04*air)/.10)*(1-risk)
transition = fit(np.c_[phase,speed,air,risk],np.c_[mix,ready],48,steps,rng)

# Horizontal feedback per axis, referenced to pre-correction targets.
pelvis, chest, velocity = signed()*.26,signed()*.31,signed()*7
air = (u()<.25).astype(float)
tilt = chest-pelvis
offset = -.72*pelvis-.24*chest-.011*velocity
brace = np.clip(-.65*tilt-.008*velocity,-.11,.11)
severity = smooth(np.maximum(abs(chest)/.14, abs(velocity)/3))
reaction = fit(np.c_[pelvis,chest,velocity,air],
               np.c_[np.clip(offset,-.14,.14)*(1-.6*air)*8,brace*8,severity],40,steps,rng)
print(json.dumps(dict(plant=plant,transition=transition,reaction=reaction),separators=(',',':')))
