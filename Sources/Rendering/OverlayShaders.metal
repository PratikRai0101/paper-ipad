#include <metal_stdlib>
using namespace metal;

struct OverlayVertex {
    float2 position;
    float4 color;
};

struct VertexOut {
    float4 position [[position]];
    float4 color;
};

vertex VertexOut overlay_vertex(
    uint vertexID [[vertex_id]],
    constant OverlayVertex *vertices [[buffer(0)]],
    constant float2 &viewportSize [[buffer(1)]]
) {
    OverlayVertex v = vertices[vertexID];
    float2 ndc;
    ndc.x = (v.position.x / max(viewportSize.x, 1.0)) * 2.0 - 1.0;
    ndc.y = 1.0 - (v.position.y / max(viewportSize.y, 1.0)) * 2.0;

    VertexOut out;
    out.position = float4(ndc, 0.0, 1.0);
    out.color = v.color;
    return out;
}

fragment float4 overlay_fragment(VertexOut in [[stage_in]]) {
    return in.color;
}
