"""Original casual piano music for the "be right back" screen: four 100 s tunes, each starts from
silence and ends ringing out. Notes: Salamander Grand Piano by Alexander Holm (CC BY 3.0).
Run: uv run --with numpy --with scipy python piano.py samples piano.flac"""
import sys,glob,os,re,subprocess,numpy as np
from scipy.signal import resample_poly,butter,sosfilt,fftconvolve
SR=48000; BPM=86.4; BEAT=60/BPM; rng=np.random.default_rng(7)
N={'C':0,'D':2,'E':4,'F':5,'G':7,'A':9,'B':11}
def midi(n):
    m=re.fullmatch(r'([A-G])([#bs]?)(\d)',n); return 12*(int(m[3])+1)+N[m[1]]+{'#':1,'s':1,'b':-1,'':0}[m[2]]
S={}
for f in glob.glob(sys.argv[1]+'/*.mp3'):
    a=np.frombuffer(subprocess.run(['ffmpeg','-v','error','-i',f,'-f','f32le','-ac','2','-ar',str(SR),'-'],capture_output=True,check=True).stdout,np.float32).reshape(-1,2)
    on=np.argmax(np.abs(a).max(1)>0.02*np.abs(a).max()); S[midi(os.path.basename(f)[:-4])]=a[max(0,on-96):]
cache={}
def tone(m):
    if m not in cache:
        k=min(S,key=lambda x:abs(x-m)); r=2**((m-k)/12); a=S[k]
        if m!=k:
            x=np.arange(0,len(a)-1,r); a=np.stack([np.interp(x,np.arange(len(a)),a[:,c]) for c in(0,1)],1)
        cache[m]=a
    return cache[m]
Q={'maj7':(0,4,7,11,14),'6':(0,4,7,9,14),'m7':(0,3,7,10,14),'7':(0,4,7,10,14),'m6':(0,3,7,9,14)}
def chord(c):
    m=re.fullmatch(r'([A-G][#b]?)(maj7|m7|m6|7|6)',c); r=midi(m[1]+'0')%12; return r,Q[m[2]]
T=[
 ('F',"Fmaj7|Dm7|Gm7|C7|Am7|Dm7|Gm7 C7|F6",
  "r:.5 C5:.5 D5:.5 C5:.5 A4:2|r:.5 A4:.5 C5:.5 A4:.5 F4:2|r:.5 G4:.5 A4:.5 Bb4:.5 D5:1 C5:1|Bb4:.5 A4:.5 G4:1 E4:2|r:.5 G4:.5 A4:.5 C5:.5 E5:1.5 D5:.5|C5:1 A4:.5 C5:.5 D5:2|r:.5 D5:.5 C5:.5 Bb4:.5 A4:.5 G4:.5 E4:1|F4:3 r:1",
  "Bbmaj7|Bbm6|Am7|D7|Gm7|C7|F6|C7",
  "D5:1.5 C5:.5 D5:1 F5:1|Db5:1.5 C5:.5 Bb4:2|C5:1 E5:.5 C5:.5 A4:2|F#4:.5 A4:.5 C5:1 Eb5:1 D5:1|Bb4:1.5 A4:.5 Bb4:1 D5:1|C5:.5 Bb4:.5 A4:.5 G4:.5 E4:2|F4:1 A4:1 C5:2|r:1 G4:1 A4:1 Bb4:1",'stride',"Gm7 C7"),
 ('C',"Cmaj7|Em7|Fmaj7|G7|Em7|Am7|Dm7 G7|C6",
  "E5:1.5 D5:.5 B4:2|r:1 G4:.5 B4:.5 D5:2|C5:1.5 A4:.5 E5:1 C5:1|D5:3 r:1|r:.5 G4:.5 B4:.5 D5:.5 G5:1.5 E5:.5|C5:1 E5:1 A4:2|F4:.5 A4:.5 C5:1 B4:1 D5:1|C5:3 r:1",
  "Am7|Em7|Fmaj7|C6|Dm7|G7|Em7 A7|Dm7 G7",
  "A4:.5 C5:.5 E5:1 D5:.5 C5:.5 E5:1|B4:1.5 G4:.5 B4:2|A4:.5 C5:.5 E5:1 G5:1 E5:1|D5:.5 E5:.5 C5:3|F5:1.5 E5:.5 D5:1 A4:1|B4:1 D5:1 F5:2|E5:1 G4:1 C#5:1 E5:1|D5:1 F4:1 G4:1 B4:1",'broken',"Dm7 G7"),
 ('G',"Gmaj7|E7|Am7|D7|Bm7|E7|Am7 D7|G6",
  "B4:1 D5:1 F#5:.5 E5:.5 D5:1|G#4:.5 B4:.5 D5:1 E5:2|C5:1 E5:1 G5:.5 E5:.5 C5:1|A4:1 F#4:1 D5:2|r:.5 B4:.5 D5:.5 F#5:.5 A5:1 F#5:1|E5:1 D5:.5 B4:.5 G#4:2|A4:.5 B4:.5 C5:.5 E5:.5 D5:1 F#4:1|G4:3 r:1",
  "Cmaj7|Cm6|Bm7|E7|Am7|D7|G6|D7",
  "E5:2 G5:1 E5:1|Eb5:2 C5:1 A4:1|D5:1.5 B4:.5 F#4:2|G#4:1 B4:1 E5:1 D5:1|C5:1.5 B4:.5 A4:1 E5:1|D5:.5 C5:.5 A4:1 F#4:2|G4:1 B4:1 D5:2|r:1 C5:1 A4:1 F#4:1",'stride',"Am7 D7"),
 ('Bb',"Bbmaj7|Gm7|Cm7|F7|Dm7|Gm7|Cm7 F7|Bb6",
  "F4:.5 Bb4:.5 D5:1 C5:.5 Bb4:.5 A4:1|Bb4:2 r:.5 G4:.5 Bb4:.5 D5:.5|Eb5:1.5 D5:.5 C5:1 G4:1|A4:1 C5:1 F5:2|F5:.5 D5:.5 A4:1 C5:1 D5:1|Bb4:3 r:1|G4:.5 Bb4:.5 Eb5:1 D5:.5 C5:.5 A4:1|Bb4:3 r:1",
  "Ebmaj7|F7|Dm7|G7|Cm7|F7|Bb6|F7",
  "G5:1.5 F5:.5 D5:1 Bb4:1|C5:1 Eb5:1 A4:2|F5:1.5 Eb5:.5 D5:1 A4:1|B4:1 D5:1 F5:1 Ab5:1|G5:1 Eb5:1 C5:2|F5:.5 Eb5:.5 C5:.5 A4:.5 Eb5:2|D5:1 Bb4:1 F4:2|r:1 F4:1 G4:1 A4:1",'broken',"Cm7 F7")]
LEN=400*SR; mix=np.zeros((LEN+4*SR,2),np.float32)
swing=lambda b:(int(b)+{0:.0,.5:.6}.get(round(b%1,2),b%1))
def play(beat,m,dur,vel):
    """vel 0..1; softer notes are darker, as on a real piano."""
    t=max(0,int((swing(beat)*BEAT+rng.normal(0,.006))*SR)); a=tone(m); n=min(len(a),int(dur*BEAT*SR)+int(.45*SR))
    x=a[:n].copy(); rel=min(n,int(.45*SR)); x[-rel:]*=np.linspace(1,0,rel)[:,None]**2
    x=sosfilt(butter(1,min(18000,900+9000*vel**1.3*(1+max(0,m-60)/24)),fs=SR,output='sos'),x,axis=0)
    e=min(len(mix),t+n); mix[t:e]+=(x[:e-t]*vel**1.5).astype(np.float32)
def left(bar,cs,style,busy):
    cs=cs.split(); span=4/len(cs)
    for i,c in enumerate(cs):
        r,q=chord(c); b=bar*4+i*span; low=r+36 if r>=4 else r+48
        if low>46: low-=12
        voice=sorted((r+x)%12+(48 if (r+x)%12>=4 else 60) for x in(q[1],q[3],q[4]))
        play(b,low,span*.95,.52)
        if style=='stride':
            for at in([1,2.5] if span==4 else [1]):
                for v in voice: play(b+at,v,.9 if at==1 else 1.3,.30+rng.uniform(-.03,.03))
            if span==4 and busy: play(b+2,low+7 if low+7<50 else low-5,1,.40)
        else:
            seq=[low+q[2],voice[0],voice[1],voice[2],voice[1],voice[0]] if span==4 else [low+q[2],voice[0],voice[1]]
            for k,v in enumerate(seq): play(b+.5+k*.5,v,span-.5-k*.5,.30+.04*(k==2)+rng.uniform(-.03,.03))
def right(bar,text,color,cs):
    b=bar*4
    for item in text.split():
        n,d=item.split(':'); d=float(d)
        if n!='r':
            m=midi(n); v=.60+.06*(b%2==0)+.05*(m>74)+rng.uniform(-.04,.04)
            if color==2 and d>=1: play(b-.12,m-1 if m%12 not in(0,5) else m-2,.12,.38)
            play(b,m,d*1.05,v)
            c=cs.split(); r,q=chord(c[-1] if b%4>=2 and len(c)>1 else c[0])
            if color and d>=1:
                under=max((x for x in range(m-9,m-2) if (x-r)%12 in [y%12 for y in q]),default=None)
                if under: play(b,under,d,.38)
            if color==3 and d>=2: play(b+1,m+12 if m<70 else m,d-1,.30)
        b+=d
for k,(key,ca,ma,cb,mb,style,turn) in enumerate(T):
    base=k*36
    for part,(c,m,color) in enumerate([(ca,ma,0),(ca,ma,1),(cb,mb,1),(ca,ma,3 if k%2 else 2)]):
        for i,(x,y) in enumerate(zip(c.split('|'),m.split('|'))):
            bar=base+part*8+i; left(bar,x,style,part>0); right(bar,y,color,x)
    r=midi(key+'0')%12; tonic=ca.split('|')[0]; b=base+32
    left(b,tonic,style,False); left(b+1,turn,style,False)
    top=r+60 if r>=4 else r+72
    for j,(o,at) in enumerate([(4,0),(7,1),(9,2)]): play(b*4+at,top+o,1,.5)
    for j,(o,at) in enumerate([(9,0),(7,1),(2,2),(4,3)]): play((b+1)*4+at,top+o,1,.46)
    low=r+36 if r>=4 else r+48
    for j,o in enumerate([0-(12 if low>46 else 0),7,16,19,24+2,24+7]): play((b+2)*4+j*.5,low+o,4.2-j*.5,.5-.04*j)
ir_t=np.arange(int(1.6*SR))/SR
ir=np.stack([sosfilt(butter(1,[250,4500],btype='band',fs=SR,output='sos'),rng.normal(size=len(ir_t))*np.exp(-ir_t*4.2)) for _ in(0,1)],1); ir[:int(.012*SR)]=0
ir/=np.sqrt((ir**2).sum(0))
wet=np.stack([fftconvolve(mix[:,c],ir[:,c])[:len(mix)] for c in(0,1)],1)
out=(mix+.16*wet)
# Every tune ends in silence before the next one starts.
for k in range(1,5):
    e=k*100*SR; f=int(.9*SR); out[e-f:e]*=np.linspace(1,0,f)[:,None]
out=out[:LEN]; out/=np.abs(out).max()*1.1
for k in range(4): print(T[k][0],'rms dB',round(20*np.log10(np.sqrt((out[k*100*SR:(k+1)*100*SR]**2).mean())),1))
raw=(out*2**23).astype(np.int32)*256
subprocess.run(['ffmpeg','-v','error','-y','-f','s32le','-ar',str(SR),'-ac','2','-i','-','-af','acompressor=threshold=-22dB:ratio=2:attack=25:release=250','-c:a','flac','-sample_fmt','s32',sys.argv[2]],input=raw.tobytes(),check=True)
