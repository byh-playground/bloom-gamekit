import * as libm from '../deterministic/libm.generated.js';

class PointerGestures {
    /** 두 방향 사이의 부호 있는 최단 회전각. 라디안이며 회전 중심의 무시 반경은 호출자가 결정한다. */
    static angleDelta(current, previous) {
        const DIFFERENCE = current - previous;
        return libm.atan2(libm.sin(DIFFERENCE), libm.cos(DIFFERENCE));
    }

    /** 축 이름과 무관한 평면 드래그. 변위와 길이 제한 비율을 분리해 게임이 발사와 표시 양쪽에 사용할 수 있다. */
    static dragInto(startX, startY, x, y, limit, out) {
        if (!(limit >= 0)) {
            throw new RangeError('limit must be non-negative');
        }
        out.dx = x - startX;
        out.dy = y - startY;
        out.distance = libm.hypot(out.dx, out.dy);
        out.scale = out.distance > limit ? limit / out.distance : 1;
        return out;
    }
}
const ANGLE_DELTA = PointerGestures.angleDelta;
const DRAG_INTO = PointerGestures.dragInto;
export { ANGLE_DELTA as angleDelta, DRAG_INTO as dragInto };
