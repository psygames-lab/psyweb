// Compact keyboard. Each cell is key[:width] in key units. An underscore leaves a gap.
const ROWS = [
  "Escape _ F1 F2 F3 F4 _ F5 F6 F7 F8 _ F9 F10 F11 F12",
  "Backquote 1 2 3 4 5 6 7 8 9 0 Minus Equal Backspace:3",
  "Tab:1.5 Q W E R T Y U I O P BracketLeft BracketRight Backslash:2.5",
  "CapsLock:1.75 A S D F G H J K L Semicolon Quote Enter:3.25",
  "ShiftLeft:2.25 Z X C V B N M Comma Period Slash ShiftRight:1.5 _:0.25 ArrowUp",
  "ControlLeft:1.25 MetaLeft:1.25 AltLeft:1.25 Space:5 AltRight MetaRight ContextMenu ControlRight _:0.25 ArrowLeft ArrowDown ArrowRight"
]
const LEGEND = {
  "Escape": "Esc", "Backquote": "`", "Minus": "−", "Equal": "=",
  "BracketLeft": "[", "BracketRight": "]", "Backslash": "\\", "CapsLock": "Caps", "Semicolon": ";",
  "Quote": "'", "ShiftLeft": "Shift", "ShiftRight": "Shift", "Comma": ",", "Period": ".", "Slash": "/",
  "ControlLeft": "Ctrl", "ControlRight": "Ctrl", "MetaLeft": "◆", "MetaRight": "◆", "AltLeft": "Alt",
  "AltRight": "Alt", "ContextMenu": "≡", "ArrowLeft": "←", "ArrowDown": "↓", "ArrowRight": "→",
  "ArrowUp": "↑"
}
const ALIAS = {
  "Left": "ArrowLeft", "Right": "ArrowRight", "Down": "ArrowDown", "Up": "ArrowUp",
  "Shift": "ShiftLeft", "Ctrl": "ControlLeft", "Alt": "AltLeft", "Meta": "MetaLeft",
  "Windows": "MetaLeft", "Command": "MetaLeft", "Menu": "ContextMenu", "QuoteLeft": "Backquote",
  "Apostrophe": "Quote", "BackSlash": "Backslash", "Backtab": "Tab"
}

const ink = '#101827', shell = '#233149', cap = '#3a4c69', edge = '#526782'
const light = '#e5eefc', mint = '#62f1c4'

function physicalKey(key) {
  return ALIAS[key] ?? key.replace(/^(Key|Digit)/, '')
}

export function drawInputs(canvas, controls, devices = Object.keys(controls)) {
  const ctx = canvas.getContext('2d')
  const keyboards = devices.filter(d => d.startsWith('keyboard'))
  const others = devices.filter(d => !d.startsWith('keyboard'))
  const height = Math.max(1, keyboards.length + Math.ceil(others.length / 2)) * 182
  if (canvas.width !== 560) canvas.width = 560
  if (canvas.height !== height) canvas.height = height
  ctx.save()
  ctx.fillStyle = ink
  ctx.fillRect(0, 0, 560, height)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  function box(x,y,w,h,color,r=3) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(x,y,w,h,r)
    ctx.fill()
  }
  function dot(x,y,r,color) {
    ctx.beginPath()
    ctx.arc(x,y,r,0,Math.PI*2)
    ctx.fillStyle = color
    ctx.fill()
  }
  function text(x,y,str,color=light,size=12) {
    ctx.fillStyle = color
    ctx.font = '600 ' + size + 'px system-ui, sans-serif'
    ctx.fillText(str,x,y)
  }
  function keyboard(values) {
    const held = new Set(Object.keys(values).filter(k => values[k]).map(physicalKey))
    box(0,22,560,157,edge,9)
    box(1,23,558,155,shell,8)
    ROWS.forEach((row,i) => {
      let unit = 0
      for (const cell of row.split(' ')) {
        const [key,w=1] = cell.split(':')
        const x = Math.round(9 + unit*34), y = 29 + i*23 + (i ? 5 : 0)
        unit += Number(w)
        if (key === '_') continue
        const width = Math.round(9+unit*34)-x-3, height = 21
        const label = LEGEND[key] ?? key
        const down = held.has(key)
        box(x,y+1,width,height,ink)
        box(x,y,width,height-1,down ? mint : cap)
        text(x+width/2,y+height/2,label,down ? ink : light,key.startsWith('Arrow') ? 15 : label.length > 1 ? 11 : 13)
      }
    })
  }
  function mouse(v) {
    box(82,6,82,142,edge,41)
    box(84,8,78,138,shell,39)
    box(87,11,35,57,v.button0 ? mint : cap,[34,3,3,4])
    box(124,11,35,57,v.button2 ? mint : cap,[3,34,4,3])
    box(115,23,16,37,ink,8)
    box(118,26,10,29,v.button1 ? mint : edge,5)
    for (let y=33; y<=47; y+=5) box(120,y,6,1,ink)
    for (let j=0;j<2;j++) box(77,60+j*22,6,19,v['button'+(4-j)] ? mint : cap)
    box(111,119,24,3,edge)
  }
  function pad(v) {
    const pressed = (i,key) => v[key] ?? v['button'+i]
    for (let i=0;i<2;i++) {
      const x = i ? 167 : 31
      const trigger = pressed(6+i,i ? 'rt':'lt') || 0
      box(x+5,2,38,15,cap,6)
      if (trigger) box(x+5,2,38*trigger,15,mint,6)
      text(x+24,10,i?'RT':'LT',trigger ? ink : light,10)
      const down = pressed(4+i,i?'rb':'lb')
      box(x,19,48,13,down ? mint : cap,5)
      text(x+24,26,i?'RB':'LB',down ? ink : light,10)
    }
    ctx.beginPath()
    for (const [x,y] of [[7,136],[10,106],[19,66],[25,50],[34,40],[48,34],[65,33],[93,38],[107,42],[139,42],[153,38],[181,33],[198,34],[212,40],[221,50],[227,66],[236,106],[239,136],[237,144],[232,150],[224,153],[214,151],[206,144],[185,116],[175,109],[157,114],[89,114],[71,109],[61,116],[40,144],[32,151],[22,153],[14,150],[9,144]]) ctx.lineTo(x,y)
    ctx.closePath()
    ctx.fillStyle = shell
    ctx.fill()
    ctx.strokeStyle = edge
    ctx.stroke()
    for (const [i,key] of ['up','down','left','right'].entries()) {
      box([51,51,36,66][i],[51,81,66,66][i],14,14,pressed(i+12,'dpad_'+key)?mint:cap)
    }
    box(51,66,14,14,cap)
    for (const [i,key] of ['south','east','west','north'].entries()) {
      const x = [188,210,166,188][i], y = [95,73,73,51][i]
      const down = pressed(i,key)
      dot(x,y,11,down ? mint : cap)
      text(x,y,'ABXY'[i],down ? ink : light)
    }
    for (const [i,side] of ['left','right'].entries()) {
      const x = i ? 151 : 95
      const dx = v[side+'_x'] ?? v['axis'+i*2] ?? 0
      const dy = v[side+'_y'] ?? v['axis'+(i*2+1)] ?? 0
      const length = Math.hypot(dx,dy)
      const down = pressed(10+i,side+'_stick')
      dot(x,96,19,ink)
      const ax = x+dx*8/Math.max(1,length), ay = 96+dy*8/Math.max(1,length)
      dot(ax,ay,11,down || length>0.05 ? mint : edge)
      if (!down) dot(ax,ay,8,cap)
      box(i?137:96,53,13,7,pressed(8+i,i?'start':'back')?mint:edge)
    }
    dot(123,57,8,pressed(16,'guide')?mint:edge)
  }
  if (!devices.length) text(280,91,'No input recorded')
  for (const [i,device] of [...keyboards,...others].entries()) {
    const v = controls[device] ?? {}
    const n = i-keyboards.length
    ctx.save()
    if (n<0) ctx.translate(0,182*i)
    else ctx.translate((n%2)*280+(others.length===1?157:17),182*(keyboards.length+Math.floor(n/2)))
    const pointer = /^(mouse|pointer)/.test(device)
    let title = device.replace('pointer','mouse').replace(':','  ').toUpperCase()
    if (pointer && v.x != null && v.y != null) title += '    (' + Math.trunc(v.x) + ', ' + Math.trunc(v.y) + ')'
    text(n<0?280:123,11,title,mint,11)
    if (n<0) keyboard(v)
    else {
      ctx.translate(0,23)
      if (pointer) mouse(v)
      else if (device.startsWith('gamepad')) pad(v)
    }
    ctx.restore()
  }
  ctx.restore()
}
