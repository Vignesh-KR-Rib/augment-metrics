using System.Text.Json.Serialization;

namespace AugmentMetrics.Api.Models;

public sealed class AugmentApiResponse
{
    [JsonPropertyName("records")]
    public List<AugmentApiRecord> Records { get; set; } = new();

    [JsonPropertyName("pagination")]
    public AugmentApiPagination? Pagination { get; set; }
}

public sealed class AugmentApiRecord
{
    [JsonPropertyName("user_email")]
    public string? UserEmail { get; set; }

    [JsonPropertyName("service_account_name")]
    public string? ServiceAccountName { get; set; }

    [JsonPropertyName("date")]
    public string Date { get; set; } = string.Empty;

    [JsonPropertyName("model_name")]
    public string ModelName { get; set; } = string.Empty;

    [JsonPropertyName("credits_consumed")]
    public double Credits { get; set; }
}

public sealed class AugmentApiPagination
{
    [JsonPropertyName("next_cursor")]
    public string? NextCursor { get; set; }

    [JsonPropertyName("has_more")]
    public bool HasMore { get; set; }
}
