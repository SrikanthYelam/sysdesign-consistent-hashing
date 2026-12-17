using System.Buffers.Binary;
using System.Numerics;
using System.Text;

namespace CacheRing.Core;

/// <summary>MurmurHash3 x86 32-bit, seed 0. Must match src/hashing/hash.ts in the web app.</summary>
public static class Murmur3
{
    public static uint Hash(string value) => Hash(Encoding.UTF8.GetBytes(value));

    public static uint Hash(ReadOnlySpan<byte> data)
    {
        var h = 0u;
        var rest = data;
        for (; rest.Length >= 4; rest = rest[4..])
        {
            h ^= Mix(BinaryPrimitives.ReadUInt32LittleEndian(rest));
            h = BitOperations.RotateLeft(h, 13) * 5 + 0xe6546b64;
        }

        var tail = 0u;
        for (var i = rest.Length - 1; i >= 0; i--) tail = (tail << 8) | rest[i];
        if (rest.Length > 0) h ^= Mix(tail);

        h ^= (uint)data.Length;
        h = (h ^ (h >> 16)) * 0x85ebca6b;
        h = (h ^ (h >> 13)) * 0xc2b2ae35;
        return h ^ (h >> 16);
    }

    private static uint Mix(uint k) => BitOperations.RotateLeft(k * 0xcc9e2d51, 15) * 0x1b873593;
}
