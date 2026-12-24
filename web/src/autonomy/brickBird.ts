// Three projections of the same design problem. Row profiles describe the visible
// brick colours. Staggered depth gives each layer a distinct top and side face.
const profiles = {
  A: [
    '            nnn',
    '          nnbbbn',
    '          bbbnnnn',
    '         nbwwwenn',
    '        nbnwwwwwnoo',
    '      nbbbbnnnnyy',
    '    nbbccbbbnnnyy',
    '   nbcccccbbbyyyy',
    ' nnbbwwwccbbyyyyy',
    'nnnbbbnnnbbyyyyy',
    '  nnnbbbbwwyyyw',
    '      nwwwwwww',
    '        nnnn',
  ],
  B: [
    '           nnnn',
    '          nbbbbn',
    '          bbwweb',
    '         nbwwwwbooo',
    '      nbbbnnbbyy',
    '    nbccbbbbyyyy',
    '  nbbcccbbbyyyyy',
    'nnnbbwwbbbyyyyy',
    '   nnnbbbyyyww',
    '       nnwwww',
    '         nn',
  ],
  C: [
    '           nnn',
    '          nbbbn',
    '          nbwen',
    '          nbwwnoo',
    '     bbb   nnyy',
    '   bbccbb yyyyy',
    ' nnnbbbbn wwyyy',
    '     nnnwwwww',
    '        nnn',
  ],
};

export function makeBirdSvg(variant: keyof typeof profiles): string {
  const rows = profiles[variant];
  const [n, b, c, y] = variant === 'A'
    ? ['#162741', '#2561ab', '#609be7', '#ffbb23']
    : variant === 'B'
      ? ['#123736', '#18736e', '#65b7a9', '#fa8f46']
      : ['#59332c', '#bb5637', '#ec956c', '#ffbd50'];
  const colors: Record<string, string> = { n,b,c,y, w:'#f6f5ea', o:'#ed7721', e:'#101114' };
  const scale = variant === 'A' ? 20 : variant === 'B' ? 21 : 22;
  const base = 337;
  const blocks: string[] = [];
  let pupil = "";
  function brick(col:number,row:number,depth:number,fill:string,eye=false,wing=false) {
    const x = 302 + (col-9.6)*scale - depth*1.6;
    const bottom = base + (col-10)*2.7 - row*scale*.86 + depth*1.8;
    const h=scale*.86, d=scale*depth*.42, t=d*.6;
    if(eye) pupil='<g transform="translate('+x+' '+bottom+')"><circle cx="10" cy="-7" r="10.5" fill="#111318" stroke="#fff" stroke-width="2"/><circle cx="13" cy="-10" r="3.5" fill="white"/></g>';
    blocks.push('<g transform="translate('+x+' '+bottom+')">'+
      '<path d="M0 0l'+scale+' 2.7v-'+h+'L0 -'+h+'Z" fill="'+fill+'" stroke="#0002" stroke-width=".9"/>'+
      '<path d="M'+scale+' 2.7l'+d+' -'+t+'v-'+h+'l-'+d+' '+t+'Z" fill="'+fill+'"/>'+
      '<path d="M'+scale+' 2.7l'+d+' -'+t+'v-'+h+'l-'+d+' '+t+'Z" fill="#0003"/>'+
      (wing?'<g transform="translate(0 -'+h+')"><path d="M0 0l'+d+' -'+t+'l'+scale+' 2.7l-'+d+' '+t+'Z" fill="'+fill+'"/>'+
      '<path d="M0 0l'+d+' -'+t+'l'+scale+' 2.7l-'+d+' '+t+'Z" fill="#fff3"/>'+
      (wing ? '<ellipse cx="15" cy="-3" rx="6" ry="3.4" fill="'+fill+'"/><ellipse cx="15" cy="-5" rx="6" ry="3.4" fill="'+fill+'" stroke="#fff6"/>' : '')+
      '</g>':'')+(eye?'<circle cx="10" cy="-7" r="10" fill="#101114" stroke="#fff"/><circle cx="13" cy="-10" r="3" fill="white"/>':'')+'</g>');
  }
  for (const x of [9,12]) {
    brick(x,0,2,colors.o); brick(x+1,0,1,colors.o); brick(x,1,1,n); brick(x,2,1,n);
  }
  rows.slice().reverse().forEach((line,r) => {
    for(let i=0;i<line.length;i++) {
      const k=line[i];
      if(k===' ') continue;
      const depth = k==='o'||i<4?1:k==='c'?5:i<9||r>rows.length-5?3:5;
      brick(i,r+2,depth,colors[k],k==='e',!rows[rows.length-r-2]?.[i]?.trim() || k==='c');
    }
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 420" width="640" height="420">'+
    '<rect width="640" height="420" fill="#fafafa"/><ellipse cx="345" cy="342" rx="113" ry="13" fill="#000" opacity=".065"/>'+
    blocks.join('')+pupil+'</svg>';
}
