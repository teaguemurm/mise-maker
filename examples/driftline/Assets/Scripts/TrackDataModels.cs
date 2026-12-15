using System;
using System.Collections.Generic;
using UnityEngine;

namespace Driftline
{
    [Serializable]
    public sealed class TrackWaypointData
    {
        public string id;
        public string name;
        public float x;
        public float y;
        public float z;
        public float width = 13f;
        public float bankingDeg;
        public string surface = "asphalt";
        public bool isBoostPad;
        public bool isCheckpoint;

        public Vector3 Position => new Vector3(x, y, z);
    }

    [Serializable]
    public sealed class TrackDefinitionData
    {
        public string id = "coastal_circuit";
        public string name = "Coastal Circuit";
        public string description;
        public int laps = 3;
        public bool closedLoop = true;
        public float defaultWidth = 13f;
        public List<TrackWaypointData> waypoints = new List<TrackWaypointData>();
    }
}
