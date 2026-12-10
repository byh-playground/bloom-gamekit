// Optional colored-mesh detail maps packed as albedo detail, RGB normal, and RGB ORM rows.
// UV stays in object coordinates; opacity, tint routing and depth semantics are unchanged.
export const MESH_DETAIL = `
uniform sampler2D u_detailTexture;
uniform vec4 u_detailRect;
uniform vec2 u_detailRepeat;
uniform float u_detailRowStep;
uniform vec3 u_detailSun;
varying vec3 v_detail;
vec4 shadeMeshDetail(vec4 color){
    if(v_detail.z>.5 || color.a<.02) return color;
    vec2 local=v_detail.xy/u_detailRepeat;
    vec2 uv=u_detailRect.xy+fract(local)*u_detailRect.zw;
    vec2 row=vec2(0.0,u_detailRowStep);
    vec3 detail=texture2D(u_detailTexture,uv).rgb;
    vec3 normal=normalize(texture2D(u_detailTexture,uv+row).rgb*2.0-1.0);
    vec3 orm=texture2D(u_detailTexture,uv+row*2.0).rgb;
    vec3 sun=normalize(u_detailSun);
    float footprint=max(length(dFdx(local)),length(dFdy(local)));
    float weight=1.0-smoothstep(.18,.8,footprint);
    float relief=(dot(normal,sun)-sun.z)*.42;
    vec3 halfVector=normalize(sun+vec3(0.0,0.0,1.0));
    float sheen=pow(max(0.0,dot(normal,halfVector)),mix(36.0,8.0,orm.g))*(1.0-orm.g)*(.031+orm.b*.11);
    vec3 result=clamp(color.rgb*(1.0+weight*((detail-.5)*.85+relief+(orm.r-.94)*.24))+
        vec3(sheen*color.a*weight),0.0,color.a);
    return vec4(result,color.a);
}`;
