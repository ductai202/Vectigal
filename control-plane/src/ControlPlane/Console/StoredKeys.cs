using System.Xml.Linq;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Microsoft.EntityFrameworkCore;
using Tollgate.ControlPlane.Data;

namespace Tollgate.ControlPlane.Console;

/// <summary>
/// The keys that protect the short-lived cookies of signing in. They are in the database, so a person can start at one
/// control plane and finish at another. A session does not depend on them: its ID is random, and only its hash is stored.
/// </summary>
public sealed class StoredKeys(IServiceScopeFactory scopes) : IXmlRepository
{
    public IReadOnlyCollection<XElement> GetAllElements() => Run(db =>
        db.Database.SqlQuery<string>($"SELECT xml AS \"Value\" FROM data_protection_keys").ToList().ConvertAll(xml => XElement.Parse(xml)));

    public void StoreElement(XElement element, string friendlyName) => Run(db => db.Database.ExecuteSql(
        $"INSERT INTO data_protection_keys (name, xml, created_at) VALUES ({friendlyName}, {element.ToString(SaveOptions.DisableFormatting)}, now())"));

    private T Run<T>(Func<ControlPlaneDb, T> work)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ControlPlaneDb>();
        using var transaction = db.Database.BeginTransaction();
        db.Database.ExecuteSql($"SELECT set_config('app.data_protection', 'on', true)");
        var result = work(db);
        transaction.Commit();
        return result;
    }
}
