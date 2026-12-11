"""Regenerate full-double-precision MetPy/PyProj reference fixtures for WASM diagnostics.
Run with the backend scientific Python, from the repository root.
"""
import json
from pathlib import Path
import numpy as np
import metpy
from metpy.calc import vector_derivative, geospatial_gradient, frontogenesis
from metpy.units import units
import pyproj

cases=[]
for label, lat0, lat1, lat2, a, b, lon0, reference in [
    ('lcc-sphere-grid',38.5,38.5,38.5,6371229.,6371229.,-97.5,'grid'),
    ('lcc-ellipsoid-earth',40,30,60,6378137.,6356752.314245,-97.,'earth'),
    ('lcc-southern-earth',-35,-30,-60,6378137.,6356752.314245,140.,'earth')]:
    nx,ny=9,7
    xs=np.linspace(-900000,600000,nx);ys=np.linspace(-600000,450000,ny)
    xx,yy=np.meshgrid(xs,ys);dx=xs[1]-xs[0];dy=ys[1]-ys[0]
    proj=pyproj.Proj(proj='lcc',lat_0=lat0,lon_0=lon0,lat_1=lat1,lat_2=lat2,a=a,b=b)
    lon,lat=proj(xx,yy,inverse=True)
    factors=proj.get_factors(lon,lat)
    # Conformal map scales; PyProj computes these independently of the JS inverse.
    k=(np.asarray(factors.parallel_scale)+np.asarray(factors.meridional_scale))/2
    gamma=np.deg2rad(factors.meridian_convergence)
    u=12+1e-5*xx+2e-6*yy+2*np.sin(xx/200000)
    v=-3-3e-6*xx-4e-6*yy+np.cos(yy/170000)
    theta=300+1e-5*xx+2e-5*yy+.8*np.cos(yy/130000)
    A,B,C,D=[q.magnitude for q in vector_derivative(u*units('m/s'),v*units('m/s'),dx=dx*units.m,dy=dy*units.m,parallel_scale=k,meridional_scale=k)]
    gx,gy=[q.magnitude for q in geospatial_gradient(theta*units.K,dx=dx*units.m,dy=dy*units.m,parallel_scale=k,meridional_scale=k)]
    stretch=A-D;shear=B+C;total=np.hypot(stretch,shear)
    angle=(.5*np.arctan2(shear,stretch)-gamma)%np.pi
    expected={'advection':-u*gx-v*gy,'divergence':A+D,'vorticity':C-B,
        'stretchingDeformation':stretch,'shearingDeformation':shear,'totalDeformation':total,
        'dilatationAxis':angle,'contractionAxis':(angle+np.pi/2)%np.pi,
        'gradientX':gx,'gradientY':gy,
        'frontogenesis':frontogenesis(theta*units.K,u*units('m/s'),v*units('m/s'),dx=dx*units.m,dy=dy*units.m,parallel_scale=k,meridional_scale=k).magnitude}
    if reference=='earth':
        u,v=u*np.cos(gamma)+v*np.sin(gamma),-u*np.sin(gamma)+v*np.cos(gamma)
    cases.append({'name':label,'grid':{'grid_type':'lambert','ni':nx,'nj':ny,'proj_params':{
        'lat_0':lat0,'lon_0':lon0,'lat_1':lat1,'lat_2':lat2,'a':a,'b':b,
        'x_first':float(xs[0]),'x_last':float(xs[-1]),'y_first':float(ys[0]),'y_last':float(ys[-1])}},
        'windReference':reference,'u':u.ravel().tolist(),'v':v.ravel().tolist(),'scalar':theta.ravel().tolist(),
        'expected':{key:value.ravel().tolist() for key,value in expected.items()},
        'expectedScale':k.ravel().tolist(),'expectedAlpha':(-gamma).ravel().tolist()})
report={'metpy':metpy.__version__,'pyproj':pyproj.__version__,'cases':cases}
p=Path('frontend/src/__tests__/fixtures/diagnostics-reference.json');p.write_text(json.dumps(report,indent=2)+'\n');print(p)
