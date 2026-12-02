namespace BumblebeeWin;
public static class CredentialInput
{
    public static string Extract(string input)
    {
        input = input.Trim();
        const string marker = "SWARM_TOKEN='";
        var start = input.IndexOf(marker, StringComparison.Ordinal);
        if (start < 0) return input;
        start += marker.Length;
        var end = input.IndexOf('\'', start);
        return end > start ? input[start..end] : "";
    }
}
