"""Temporary click-through Gamescope overlay. All drawing happens on the asyncio thread."""
import ctypes as C
import os
import textwrap
P,U,I,D,S=C.c_void_p,C.c_ulong,C.c_int,C.c_double,C.c_char_p

class Visual(C.Structure):
    _fields_=[('visual',P),('vid',U),('screen',I),('depth',I),('cls',I),('red',U),
              ('green',U),('blue',U),('map',I),('bits',I)]

class Attributes(C.Structure):
    _fields_=[('background_pixmap',U),('background_pixel',U),('border_pixmap',U),('border_pixel',U),
              ('bit_gravity',I),('win_gravity',I),('backing_store',I),('backing_planes',U),
              ('backing_pixel',U),('save_under',I),('event_mask',C.c_long),('skip',C.c_long),
              ('override_redirect',I),('colormap',U),('cursor',U)]

def bind(lib,name,res,*args):
    fn=getattr(lib,name)
    fn.restype,fn.argtypes=res,args
    return fn

class Panel:
    d=None
    ctx=None
    surface=None
    def __init__(self):
        self.x=C.CDLL("libX11.so.6")
        self.c=C.CDLL("libcairo.so.2")
        self.ext=C.CDLL('libXext.so.6')
        try:
            self.open()
        except Exception:
            self.close()
            raise

    def open(self):
        x=self.x
        for name in dict.fromkeys([os.environ.get('DISPLAY') or ':0',':0']):
            self.d=d=bind(x,'XOpenDisplay',P,S)(name.encode())
            if d: break
        if not d: raise RuntimeError("No display")
        root=bind(x,'XDefaultRootWindow',U,P)(d)
        screen=bind(x,'XDefaultScreen',I,P)(d)
        self.w=w=bind(x,'XDisplayWidth',I,P,I)(d,screen)
        self.h=h=bind(x,'XDisplayHeight',I,P,I)(d,screen)
        vi=Visual()
        if not bind(x,'XMatchVisualInfo',I,P,I,I,I,P)(d,screen,32,4,C.byref(vi)):
            raise RuntimeError("No 32-bit visual")
        attr=Attributes()
        attr.override_redirect=1
        attr.colormap=bind(x,'XCreateColormap',U,P,U,P,I)(d,root,vi.visual,0)
        self.win=win=bind(x,'XCreateWindow',U,P,U,I,I,I,I,I,I,I,P,U,P)(
            d,root,0,0,w,h,0,32,1,vi.visual,2|8|512|8192,C.byref(attr))
        bind(x,'XStoreName',I,P,U,S)(d,win,b'ExileDeck')
        bind(self.ext,'XShapeCombineRectangles',None,P,U,I,I,I,P,I,I,I)(d,win,2,0,0,None,0,0,0)
        atom=bind(x,'XInternAtom',U,P,S,I)(d,b'GAMESCOPE_EXTERNAL_OVERLAY',0)
        one=U(1)
        bind(x,'XChangeProperty',I,P,U,U,U,I,I,P,I)(d,win,atom,6,32,0,C.byref(one),1)
        buf=bind(x,'XCreatePixmap',U,P,U,I,I,I)(d,win,w,h,32)
        self.surface=bind(self.c,'cairo_xlib_surface_create',P,P,U,P,I,I)(d,buf,vi.visual,w,h)
        self.ctx=bind(self.c,'cairo_create',P,P)(self.surface)
        self.buf=buf

    def draw(self,rows,title,subtitle,card=None):
        c=self.c
        def op(name,*types):
            f=bind(c,'cairo_'+name,None,P,*types)
            return lambda *args:f(self.ctx,*args)
        color=op('set_source_rgba',D,D,D,D)
        rect=op('rectangle',D,D,D,D)
        fill=op('fill')
        move=op('move_to',D,D)
        text=op('show_text',S)
        font=op('set_font_size',D)
        cyan=(.43,.95,.81,1)
        gold=(1,.81,.42,1)
        white=(.94,.97,1,1)
        def box(x,y,w,h,accent):
            color(.02,.06,.1,.96);rect(x,y,w,h);fill()
            color(*accent);rect(x,y,3,h);fill()
        def label(x,y,txt,size,col):
            color(*col);font(size);move(x,y);text(txt.encode())
        op('set_operator',I)(1)
        color(0,0,0,0);op('paint')()
        op('set_operator',I)(2)
        scale=self.h/800
        op('scale',D,D)(scale,scale)
        op('select_font_face',S,I,I)(b'sans',0,1)
        width=self.w/scale
        muted=(.65,.74,.81,1)
        arc=op('arc',D,D,D,D,D)
        extents=bind(c,'cairo_text_extents',None,P,S,P)
        def measure(txt,size):
            font(size)
            metrics=(D*6)()
            extents(self.ctx,txt.encode(),metrics)
            return metrics[4]
        def fit(x,y,txt,size,col,available,right=False):
            while size>12 and measure(txt,size)>available:
                size-=1
            if measure(txt,size)>available:
                while txt and measure(txt+'…',size)>available:
                    txt=txt[:-1]
                txt+='…'
            label(x-measure(txt,size) if right else x,y,txt,size,col)
        def badge(x,y,code,r,icon_path=None):
            if icon_path and os.path.isfile(icon_path):
                try:
                    img=bind(c,'cairo_image_surface_create_from_png',P,S)(icon_path.encode())
                    if img:
                        try:
                            iw=bind(c,'cairo_image_surface_get_width',I,P)(img)
                            ih=bind(c,'cairo_image_surface_get_height',I,P)(img)
                            if iw>0 and ih>0:
                                target=r*2.15
                                s=min(target/iw,target/ih)
                                bind(c,'cairo_save',None,P)(self.ctx)
                                bind(c,'cairo_translate',None,P,D,D)(self.ctx,x-iw*s/2,y-ih*s/2)
                                bind(c,'cairo_scale',None,P,D,D)(self.ctx,s,s)
                                bind(c,'cairo_set_source_surface',None,P,P,D,D)(self.ctx,img,0,0)
                                bind(c,'cairo_paint',None,P)(self.ctx)
                                bind(c,'cairo_restore',None,P)(self.ctx)
                                return
                        finally:
                            bind(c,'cairo_surface_destroy',None,P)(img)
                except Exception:
                    pass
            tint={'ex':gold,'div':(.83,.77,1,1),'c':(.61,.86,1,1)}.get(code,cyan)
            for radius,rgba in ((r,tint),(r-1.5,(.08,.12,.16,1))):
                color(*rgba);arc(x,y,radius,0,6.28319);fill()
            size=min(r+1,round(2*r/max(1,len(code)*.85)))
            label(x-measure(code,size)/2,y+size*.32,code,size,tint)
        if card:
            item=card['item']
            res=card['result']
            quotes=res.get('quotes',[])
            lines=quotes[:3]
            is_trade='sample' in res
            bounds=res.get('bounds') or {}
            mods=item.get('mods') or []
            listings=res.get('listings') or []
            info=res.get('details',[])
            if item['rarity']=='Gem':
                info=['  ·  '.join(info)] if info else []
            if len(quotes)>3:
                info=info+[f"+ {len(quotes)-3} more currencies in ExileDeck"]
            ordered_mods=[]
            if mods:
                ordered_mods=[m for m in mods if m['id'] in bounds]+[m for m in mods if m['id'] not in bounds]
                shown_mods=ordered_mods[:7]
                extra_mods=max(0,len(ordered_mods)-len(shown_mods))
            else:
                shown_mods=[]
                extra_mods=0
            asks_line=''
            if is_trade and listings:
                parts_ask=[f"{l['amount']}{l['code']}"+(f"({l['age']})" if l.get('age') else '') for l in listings[:5]]
                asks_line='Asks:  '+'  ·  '.join(parts_ask)
            x,y,w=24,48,492
            body_rows=len(shown_mods)+(1 if extra_mods else 0)+(1 if shown_mods else 0) if mods else len(info)
            stack=res.get('stack')
            stack_rows=len(stack['rows'][:3])+1 if stack and stack.get('rows') else 0
            h=124+len(lines)*44+(24 if asks_line else 0)+24*stack_rows+23*body_rows+(42 if is_trade else 0)
            if y+h>786:
                y=max(12,786-h)
            box(x,y,w,h,cyan)
            start=x+18
            end=x+w-17
            kind=item['rarity'].upper()
            if item['name']!=item['base']:
                kind+='  /  '+item['base']
            if item.get('ilvl'):
                kind+=f"  ·  iLvl {item['ilvl']}"
            if item.get('corrupted'):
                kind+='  ·  CORRUPT'
            fit(start,y+23,kind,13,cyan,275)
            fit(end,y+23,card['league'],13,muted,175,True)
            fit(start,y+54,item['name'],24,white,w-34)
            top=y+68
            if is_trade:
                count=res.get('total')
                sample=res['sample']
                scope=res.get('scope')
                color(.09,.17,.22,1);rect(x+3,top,w-3,35);fill()
                txt=(count+(' match' if count=='1' else ' matches')) if count else 'Matches unknown'
                if scope:
                    txt+='  ·  '+scope
                fit(start,top+23,txt,15,white,295)
                fit(end,top+23,f"{sample} {'price' if sample==1 else 'prices'} used",14,gold if sample<3 else cyan,155,True)
                top+=42
            if not lines:
                label(start,top+16,'No priced listings found',15,gold)
            else:
                label(start,top+16,'MEDIAN ASK' if is_trade else 'PER UNIT',12,muted)
            if is_trade and lines:
                fit(end,top+16,'RANGE    /    COUNT',12,muted,198,True)
            for row in lines:
                top+=44
                fit(start,top+6,row['amount'],22,white,89)
                badge(start+109,top-2,row['code'],16,row.get('icon_path'))
                fit(start+133,top+4,'('+row['name']+')',15,white,155)
                if is_trade:
                    span=f"{row['low']}–{row['high']}" if row['low']!=row['high'] else row['low']
                    fit(end,top+4,f"{span}   /   {row['count']}",15,muted,145,True)
            if asks_line:
                top+=24
                fit(start,top+4,asks_line,13,muted,w-35)
            stack=res.get('stack')
            if stack and stack.get('rows'):
                top+=26
                label(start,top+4,f"STACK VALUE  ·  you have {stack['have']}" + (f"  ·  full stack {stack['full']}" if stack.get('full') else ''),12,muted)
                for row in stack['rows'][:3]:
                    top+=24
                    txt=f"{stack['have']} × → {row['have']}"
                    if row.get('full'):
                        txt+=f"      full {stack['full']} × → {row['full']}"
                    fit(start,top+4,txt,15,white,w-90)
                    badge(end-8,top,row['code'],11,row.get('icon_path'))
            color(.14,.22,.28,1);rect(start,top+19,w-35,1);fill()
            method=res.get('match','poe.ninja')
            if res.get('attempts',1)>1:
                method+=f"  ·  Step {res['attempts']}"
            fit(start,top+41,method,14,gold if 'Base only' in method or 'Offline' in method else cyan,315)
            if mods:
                active_n=sum(1 for m in mods if m['id'] in bounds)
                fit(end,top+41,f"{active_n}/{len(mods)} mods ON",13,cyan if active_n else gold,135,True)
                dim=(.46,.55,.62,1)
                for m in shown_mods:
                    top+=23
                    active=m['id'] in bounds
                    bx,by=start,top+30
                    if active:
                        color(*cyan);rect(bx,by,11,11);fill()
                    else:
                        color(*dim);rect(bx,by,11,11);fill()
                        color(.02,.06,.1,1);rect(bx+1.5,by+1.5,8,8);fill()
                    prefix=''
                    if m.get('kind') and m['kind']!='explicit':
                        prefix='['+m['kind'][:3].upper()+'] '
                    elif m.get('tier'):
                        prefix=f"[T{m['tier']}] "
                    fit(start+18,top+40,prefix+m['label'],13,white if active else dim,w-115)
                    if active:
                        bval=bounds.get(m['id'])
                        tag=f"≥ {bval}" if bval is not None else "ON"
                        fit(end,top+40,tag,13,cyan,62,True)
                    else:
                        fit(end,top+40,"OFF",12,dim,42,True)
                if extra_mods:
                    top+=23
                    fit(start,top+40,f"+ {extra_mods} more mod{'s' if extra_mods>1 else ''} in ExileDeck",12,muted,w-35)
                top+=23
                fit(start,top+40,"Open ExileDeck (… button) to toggle mods & filters",12,muted,w-35)
            else:
                for note in info:
                    top+=23
                    fit(start,top+40,note,14,muted,w-35)
        elif not rows:
            lines=textwrap.wrap(subtitle,36)[:4]
            x=(width-440)/2
            box(x,32,440,54+25*len(lines),cyan)
            label(x+14,61,title[:39],17,cyan)
            for n,line in enumerate(lines):
                label(x+14,89+25*n,line,18,white)
        else:
            used=[]
            for r in rows:
                left,top,right,bottom=[float(v) for v in r['box']]
                w=180 if r.get("coin") else 90
                x=right*width+8
                if x+w>width-5: x=max(4,left*width-w-8)
                y=max(3,min(761,(top+bottom)*400-17))
                while any(abs(x-a)<w and abs(y-b)<35 for a,b in used) and y<756:
                    y+=35
                y=min(y,762)
                used.append((x,y))
                accent=gold if r.get('best') else cyan
                box(x,y,w,34,accent)
                if r.get('coin'):
                    fit(x+9,y+23,r['price'].split()[0],16,accent,54)
                    badge(x+79,y+17,r['coin']['code'],14,r['coin'].get('icon_path'))
                    fit(x+99,y+22,'('+r['coin']['name']+')',14,white,w-102)
                else:
                    label(x+9,y+23,r['price'][:14],16,accent)
            box(14,752, min(width-28,465),34,cyan)
            label(25,775,subtitle[:45],15,white)
        bind(c,'cairo_surface_flush',None,P)(self.surface)
        bind(self.x,'XSetWindowBackgroundPixmap',I,P,U,U)(self.d,self.win,self.buf)
        bind(self.x,'XMapWindow',I,P,U)(self.d,self.win)
        bind(self.x,'XClearWindow',I,P,U)(self.d,self.win)
        bind(self.x,'XSync',I,P,I)(self.d,0)

    def draw_marks(self,marks,fallback=None):
        """Waystone danger check: highlight dangerous mod lines in place, or a compact list near the tooltip.
        marks: [{box:[x0,y0,x1,y1] normalized to the captured frame, level:'deadly'|'warning'}]
        fallback: {box: tooltip box or None, title, lines:[{text, level}]}
        """
        c=self.c
        def op(name,*types):
            f=bind(c,'cairo_'+name,None,P,*types)
            return lambda *args:f(self.ctx,*args)
        color=op('set_source_rgba',D,D,D,D)
        rect=op('rectangle',D,D,D,D)
        fill=op('fill')
        stroke=op('stroke')
        width_px=op('set_line_width',D)
        move=op('move_to',D,D)
        text=op('show_text',S)
        font=op('set_font_size',D)
        op('set_operator',I)(1)
        color(0,0,0,0);op('paint')()
        op('set_operator',I)(2)
        op('select_font_face',S,I,I)(b'sans',0,1)
        W,H=self.w,self.h
        red=(1,.23,.23,1)
        orange=(1,.6,.2,1)
        def tone(level):
            return orange if level=='warning' else red
        for m in marks or []:
            x0,y0,x1,y1=m['box']
            x0,y0,x1,y1=x0*W,y0*H,x1*W,y1*H
            col=tone(m.get('level'))
            pad=max(3,H*0.005)
            color(col[0],col[1],col[2],.22)
            rect(x0-pad,y0-pad,x1-x0+2*pad,y1-y0+2*pad);fill()
            color(*col);width_px(max(2,H/400))
            rect(x0-pad,y0-pad,x1-x0+2*pad,y1-y0+2*pad);stroke()
            # Marker bar just left of the line, like a Runeshape row tag.
            bw=max(5,H*0.008)
            rect(max(0,x0-pad-bw-3),y0-pad,bw,y1-y0+2*pad);fill()
        if fallback:
            scale=H/800
            lines=fallback.get('lines') or []
            title=fallback.get('title') or 'Waystone'
            fw,fh=330*scale,(34+24*max(1,len(lines)))*scale
            box=fallback.get('box')
            if box:
                bx0,by0,bx1,by1=box[0]*W,box[1]*H,box[2]*W,box[3]*H
                x=bx1+10*scale if bx1+10*scale+fw<=W else bx0-10*scale-fw
                if x<0:
                    x=max(0,min(W-fw,bx0))
                    by0=by1+8*scale
                y=by0
            else:
                x,y=W*0.5-fw/2,H*0.18
            y=max(0,min(H-fh,y))
            deadly=any(l.get('level')!='warning' for l in lines)
            accent=(.43,.95,.81,1) if fallback.get('safe') else (red if deadly or not lines else orange)
            color(.02,.06,.1,.94);rect(x,y,fw,fh);fill()
            color(*accent);rect(x,y,4*scale,fh);fill()
            color(*accent);font(15*scale);move(x+14*scale,y+23*scale);text(title.encode()[:60])
            yy=y+34*scale
            if not lines:
                color(.94,.97,1,1);font(14*scale);move(x+14*scale,yy+16*scale)
                text((fallback.get('empty') or 'No dangerous mods').encode())
            for l in lines:
                col=tone(l.get('level'))
                color(*col);rect(x+14*scale,yy+6*scale,9*scale,9*scale);fill()
                font(14*scale)
                txt=l.get('text','')
                while len(txt)>4 and self._measure(c,txt,14*scale)>fw-40*scale:
                    txt=txt[:-2]
                if txt!=l.get('text',''):
                    txt+='…'
                move(x+30*scale,yy+16*scale);text(txt.encode())
                yy+=24*scale
        bind(c,'cairo_surface_flush',None,P)(self.surface)
        bind(self.x,'XSetWindowBackgroundPixmap',I,P,U,U)(self.d,self.win,self.buf)
        bind(self.x,'XMapWindow',I,P,U)(self.d,self.win)
        bind(self.x,'XClearWindow',I,P,U)(self.d,self.win)
        bind(self.x,'XSync',I,P,I)(self.d,0)

    def _measure(self,c,txt,size):
        bind(c,'cairo_set_font_size',None,P,D)(self.ctx,size)
        metrics=(D*6)()
        bind(c,'cairo_text_extents',None,P,S,P)(self.ctx,txt.encode(),metrics)
        return metrics[4]

    def close(self):
        if self.ctx:
            try:
                bind(self.c,'cairo_destroy',None,P)(self.ctx)
            except Exception:
                pass
            self.ctx=None
        if self.surface:
            try:
                bind(self.c,'cairo_surface_destroy',None,P)(self.surface)
            except Exception:
                pass
            self.surface=None
        if self.d:
            d,self.d=self.d,None
            try:
                import select
                fd=bind(self.x,'XConnectionNumber',I,P)(d)
                if fd>=0:
                    poller=select.poll()
                    poller.register(fd,select.POLLERR|select.POLLHUP|select.POLLNVAL)
                    if poller.poll(0):
                        return
                bind(self.x,'XCloseDisplay',I,P)(d)
            except Exception:
                pass
