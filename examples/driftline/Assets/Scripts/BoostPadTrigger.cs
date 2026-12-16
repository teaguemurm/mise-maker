using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Trigger pad on the circuit that grants an instant speed boost when a player vehicle crosses it.
    /// </summary>
    public sealed class BoostPadTrigger : MonoBehaviour
    {
        private void OnTriggerEnter(Collider other)
        {
            if (other == null) return;
            var car = other.GetComponentInParent<ArcadeCarController>();
            if (car != null)
            {
                car.TriggerBoostPad();
            }
        }
    }
}
