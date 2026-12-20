import { RenderObject } from './render-object.js';

const POSITION = {
    x: RenderObject.POSITION_X,
    y: RenderObject.POSITION_Y,
    z: RenderObject.POSITION_Z,
};

/** position과 라디안 단위 Euler rotation이 각각 set(x, y, z)를 제공하는 3D 노드용 어댑터입니다. */
export class TransformPose extends RenderObject {
    static renderSchema = { ...POSITION, rx: this.ANGLE, ry: this.ANGLE, rz: this.ANGLE };

    static capture(out, node) {
        out.x = node.position.x;
        out.y = node.position.y;
        out.z = node.position.z;
        out.rx = node.rotation.x;
        out.ry = node.rotation.y;
        out.rz = node.rotation.z;
        return out;
    }

    static apply(node, pose) {
        node.position.set(pose.x, pose.y, pose.z);
        // Three.js는 같은 Euler 값에도 쿼터니언을 다시 계산한다. 부호 있는 0은 구분한다.
        const ROTATION = node.rotation;
        if (
            !Object.is(ROTATION.x, pose.rx) ||
            !Object.is(ROTATION.y, pose.ry) ||
            !Object.is(ROTATION.z, pose.rz)
        ) {
            ROTATION.set(pose.rx, pose.ry, pose.rz);
        }
    }
}

/** 월드 좌표 x, y, 높이 z와 평면 회전 rotation(라디안)을 가진 2.5D 스프라이트용 어댑터입니다. */
export class SpritePose extends RenderObject {
    static renderSchema = { ...POSITION, rotation: this.ANGLE };

    static capture(out, sprite) {
        out.x = sprite.x;
        out.y = sprite.y;
        out.z = sprite.z;
        out.rotation = sprite.rotation;
        return out;
    }

    static apply(sprite, pose) {
        sprite.x = pose.x;
        sprite.y = pose.y;
        sprite.z = pose.z;
        sprite.rotation = pose.rotation;
    }

    /** Pbr2DRenderer 단위 사각형의 로컬 원점 (0, 0)을 (x, y)에 놓습니다. z는 인스턴스에 따로 전달합니다. */
    static writeMatrix(matrix, pose, width, height) {
        const COS = Math.cos(pose.rotation);
        const SIN = Math.sin(pose.rotation);
        matrix[0] = COS * width;
        matrix[1] = SIN * width;
        matrix[2] = -SIN * height;
        matrix[3] = COS * height;
        matrix[4] = pose.x;
        matrix[5] = pose.y;
        return matrix;
    }
}
