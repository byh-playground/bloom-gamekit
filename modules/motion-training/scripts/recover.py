"""Offline capture-step, support transfer, rise and range controller."""
from latent import fit, np, sys, json

rng = np.random.default_rng(8417)
steps = int(sys.argv[1]) if len(sys.argv)>1 else 7000
n = 64000

def u():
    return rng.random(n)

def ramp(x):
    x = np.clip(x,0,1)
    return x*x*(3-2*x)

# Distil a bounded capture-point teacher. Impact is integrated over 8 solver ticks.
j, speed, aerial = u(), u(), u()
demand = j+.035*speed+.045*aerial
step = ramp((demand-.30)/.13)
fall = ramp((demand-.61)/.12)
length = step*np.minimum(.48,.11+.58*(demand-.3))
decision = fit(np.c_[j,speed,aerial],np.c_[step,fall,length],32,steps,rng)

# Relative to a changing support origin, keep one foot down during each transfer.
p, length, speed = u(), .1+.42*u(), u()
first = ramp(p/.54)
second = ramp((p-.48)/.52)
weight = ramp(p)
swing = lambda x: np.sin(np.pi*x)*(.10+.16*length+.025*speed)
stride = fit(np.c_[p,length,speed],
             np.c_[weight,first-weight,second-weight,swing(first)*5,swing(second)*5,
                   np.sin(np.pi*p)*(.30+.6*length)],48,steps,rng)

# Fold knees, shift trunk forward over the feet, then extend. Track measured pelvis.
p, pelvis, lean = u(), u(), u()
rise = ramp((p-.23)/.76)
load = ramp(p/.28)
fold = .34*load+.60*rise
h = np.clip(fold+.18*(fold-pelvis)*(1-rise),.18,.944)
angle = -(1-rise)*(.60+.2*lean)
foot = (.42-.38*load)*(1-rise)
gain = ramp(p/.26)
stand = fit(np.c_[p,pelvis,lean],np.c_[h,angle,foot,gain],40,steps,rng)

# Close only the gap created by knockback when a counter is requested.
gap, v = u()*3, u()*3
approach = fit(np.c_[gap,v],np.c_[np.clip(gap*7-v*.28,0,2.48)],24,steps,rng)
print(json.dumps(dict(decision=decision,stride=stride,stand=stand,approach=approach),separators=(',',':')))
