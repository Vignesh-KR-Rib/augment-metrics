namespace AugmentMetrics.Api.Models;

public sealed record MetricRecord(
    string User,
    bool IsServiceAccount,
    string Date,
    string Model,
    double Credits);
