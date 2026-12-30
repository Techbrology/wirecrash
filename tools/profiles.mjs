// Measurements on each original mesh in metres. z is positive toward the front.
// Front/rear bumper depth and height, door back/front z, sill, belt, roof,
// A-pillar top z, bonnet start and lower edge, boot start (distance) and lower edge.
// Zeroes omit parts absent from the original rig.
const cuts = {
  ambulance:[.39,.76,.31,.62, .79,1.92,.37,1.14,1.64,1.46, 2.2,1.01],
  canyon:[.27,.47,.3,.46, .03,.98,.22,1.05,1.53,.7, 1.18,.97,1.69,.94],
  cheetah:[.32,.34,.32,.43, -.51,.81,.22,.79,1.14,.03, .99,.5,.91,.74],
  citybus:[.32,.78,.36,.75],
  colby:[.26,.48,.24,.49, -.52,.39,.23,.95,1.45,-.23],
  compact:[.32,.51,.31,.56, -.41,.77,.29,1,1.48,.16],
  coupe:[.33,.54,.29,.57, -.59,.62,.27,.9,1.31,.06, .8,.76],
  duke:[.27,.53,.3,.52, -.41,.91,.31,.99,1.34,.47, 1,.81,1.49,.86],
  exterminator:[.29,.53,.33,.64, -.7,.92,.26,.95,1.27,.23, .83,.74],
  fairheaven:[.33,.53,.3,.54, -.14,.79,.26,.91,1.31,.32, .89,.77,1.48,.83],
  firetruck:[.44,.81,.32,.88],
  garbagetruck:[.36,.83,.45,.61],
  hatchback:[.36,.58,.32,.56, -.31,.79,.29,.98,1.34,.19, 1.11,.74],
  illinois:[.36,.58,.34,.56, -.19,.88,.29,.92,1.36,.28, 1.05,.76,1.78,.81],
  kiri:[.32,.53,.32,.57, -.13,.86,.28,.91,1.31,.26, .95,.75,1.6,.82],
  maureen:[.27,.31,.32,.51, -.52,.45,.24,.69,1.05,-.04, .78,.47],
  minivan:[.39,.66,.37,.64, .205,1.16,.31,1.18,1.73,.57, 1.62,.94],
  negotiator:[.31,.52,.3,.53, -.21,.83,.29,.93,1.35,.29, .89,.8,1.43,.84],
  offroad:[.31,.58,.59,.63, -.47,.52,.5,1.21,1.61,.25, .59,1.04],
  panthera:[.36,.37,.36,.48, -.47,1,.27,.83,1.11,.27, 1.36,.61,1.45,.8],
  phoenix:[0,0,.33,.51, -.74,.72,.26,.93,1.29,.13, .78,.81,1.59,.83],
  pickup:[.4,.69,.35,.57, .02,1.12,.37,1.21,1.65,.62, 1.39,1.04,.75,1.13],
  police:[.37,.55,.36,.58, -.94,.22,.32,.96,1.32,.22, 1.58,.84,1.02,.77],
  postvan:[.4,.65,.38,.53, .45,1.47,.36,1.24,1.8,1.01, 1.78,1.04],
  rancher:[.34,.43,.45,.42, -.03,.92,.37,1.02,1.6,.62, .99,.93,.29,1.05],
  riverside:[.32,.56,.31,.57, -.21,.76,.33,.93,1.28,.26, .88,.76,1.51,.84],
  roadster:[.29,.43,.3,.47, -.55,.62,.24,.76,1.05,.17, .91,.57,.67,.76],
  schoolbus:[.44,.93,.28,.84, 0,0,0,0,0,0, 3.4,1.68],
  sedan:[.325,.575,.325,.594, -.22,.989,.255,.9,1.382,.226, 1.11,.83,1.57,.88],
  servicetruck:[.39,.98,.51,.61, -.04,1.48,.57,1.56,2.19,.71, 1.65,1.36],
  sport:[.29,.38,.33,.52, -.53,.65,.27,.76,1.08,.16],
  suv:[.35,.76,.36,.71, -.166,.99,.41,1.22,1.68,.37, 1.14,1.06],
  taxi:[.35,.57,.33,.57, -.15,.91,.31,.92,1.34,.25, 1.09,.76,1.58,.83],
  towtruck:[.29,.66,0,0, 2.05,2.96,.99,1.39,2.05,2.82],
  wagon:[.325,.575,.34,.59, -.22,.989,.255,.9,1.382,.226, 1.11,.83],
};

export function profilesFor(model) {
  const [fd,fh,rd,rh,back,front,sill,belt,roof,top,hz,hy,tz,ty]=cuts[model.name];
  const wheel=model.wheels.find(w=>w.corner==='FL');
  const width=Math.abs(wheel.x)+wheel.w/2;
  const profiles=[];
  for (const s of [1,-1]) {
    let end=0;
    for(const c of model.chunks) if(c.part==='body'||c.part.startsWith('bumper'))
      for(let j=2;j<c.pos.length;j+=3) end=Math.max(end,s*c.pos[j]);
    const [bumper,depth,height,lid,start,low]=s>0?['bumperF',fd,fh,'hood',hz,hy]:['bumperR',rd,rh,'trunk',tz,ty];
    if(model.parts[bumper]) profiles.push([bumper,[
      ([,,z])=>s*z-end+depth, ([,y])=>height-y,
      ([,y,z])=>s*z-end+depth+.22*(height-y)-.04
    ]]);
    if(model.parts[lid]){
      const span=end-start;
      const rise=s>0?Math.min(.32,Math.max(.05,(belt||low+.24)-low-.13)):.045;
      profiles.push([lid,[
        ([,,z])=>s*z-start, ([,,z])=>end-.09-s*z,
        ([,y,z])=>y-low+rise*(s*z-start)/span,
        ...[1,-1].map(side=>([x,,z])=>width*(.84-.09*(s*z-start)/span)-side*x)
      ]]);
    }
    const door=s>0?'doorL':'doorR';
    if(model.parts[door]) profiles.push([door,[
      ([x])=>s*x-width*(['sport','panthera','maureen'].includes(model.name) ? .5 : .64), ([,y])=>y-sill, ([,,z])=>z-back, ([,,z])=>front-z,
      ([,y,z])=>y-sill+z-back-.075, ([,y,z])=>y-sill+front-z-.095,
      ([,y,z])=>2*(y-sill)+front-z-.14, ([,y])=>roof-y,
      ([,y,z])=>front-z-(front-top)*(y-belt)/(roof-belt),
      // The police mesh faces -z in the supplied assets.
      ([,y,z])=>model.name==='police'?z-back-1.62*(y-belt):1
    ]]);
  }
  return {profiles,width};
}
