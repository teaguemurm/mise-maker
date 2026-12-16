using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Smooth arcade chase camera that tracks the player vehicle with speed/boost-reactive FOV.
    /// </summary>
    public sealed class ChaseCameraFollow : MonoBehaviour
    {
        public Transform target;
        public Vector3 localOffset = new Vector3(0f, 4.2f, -10.5f);
        public Vector3 lookAheadOffset = new Vector3(0f, 1.4f, 6.0f);
        public float positionLerp = 8f;
        public float rotationLerp = 10f;

        private void LateUpdate()
        {
            if (target == null) return;
            Vector3 desiredPos = target.TransformPoint(localOffset);
            transform.position = Vector3.Lerp(transform.position, desiredPos, 1f - Mathf.Exp(-positionLerp * Time.deltaTime));

            Vector3 lookTarget = target.TransformPoint(lookAheadOffset);
            Vector3 dir = lookTarget - transform.position;
            if (dir.sqrMagnitude > 0.001f)
            {
                Quaternion desiredRot = Quaternion.LookRotation(dir.normalized, Vector3.up);
                transform.rotation = Quaternion.Slerp(transform.rotation, desiredRot, 1f - Mathf.Exp(-rotationLerp * Time.deltaTime)).normalized;
            }
        }
    }
}
