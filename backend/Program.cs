using AugmentMetrics.Api.Endpoints;
using AugmentMetrics.Api.Services;
using AugmentMetrics.Api.Storage;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<StorageOptions>(builder.Configuration.GetSection("Storage"));
builder.Services.Configure<AugmentOptions>(builder.Configuration.GetSection("Augment"));

builder.Services.AddSingleton<IMetricsStore, SqliteMetricsStore>();
builder.Services.AddHttpClient<IAugmentApiClient, AugmentApiClient>();
builder.Services.AddSingleton<IWriteQueue, WriteQueue>();
builder.Services.AddHostedService<WriteWorker>();
builder.Services.AddScoped<IMetricsService, MetricsService>();

if (builder.Environment.IsDevelopment())
{
    builder.Services.AddCors(options =>
    {
        options.AddDefaultPolicy(policy => policy
            .WithOrigins("http://localhost:4200")
            .AllowAnyHeader()
            .AllowAnyMethod());
    });
}

var app = builder.Build();

// Initialize SQLite schema on startup.
using (var scope = app.Services.CreateScope())
{
    var store = scope.ServiceProvider.GetRequiredService<IMetricsStore>();
    await store.InitializeAsync(app.Lifetime.ApplicationStopping);
}

if (app.Environment.IsDevelopment())
{
    app.UseCors();
}
app.MapMetricsEndpoints();

app.Run();
